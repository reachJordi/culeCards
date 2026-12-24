//! Repetidas (vista derivada de los ejemplares) y Wantlist.

use super::economy::CUR_VAL;
use crate::db::{err, log_history, now, R};
use crate::AppState;
use rusqlite::types::Value;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Write;
use tauri::State;

/// Ejemplares activos ordenados dentro de cada carta: el nº 1 es el principal (en colección y en mejor
/// estado); el resto son sobrantes. La ficha usa el mismo criterio.
pub const RANKED: &str = "ranked AS (
  SELECT cp.*, ROW_NUMBER() OVER (
    PARTITION BY cp.card_id
    ORDER BY (cp.destination = 'coleccion') DESC,
             CASE cp.condition WHEN 'Perfecta' THEN 0 WHEN 'Buena' THEN 1 ELSE 2 END, cp.id
  ) AS rn
  FROM copies cp WHERE cp.disposed_at IS NULL)";

pub const COPY_ORDER: &str = "disposed_at IS NOT NULL, (destination = 'coleccion') DESC,
  CASE condition WHEN 'Perfecta' THEN 0 WHEN 'Buena' THEN 1 ELSE 2 END, id";

const DESTINATIONS: [&str; 4] = ["coleccion", "venta", "cambio", "reservada"];

pub(crate) fn eur(cents: Option<i64>) -> String {
    match cents {
        Some(c) => format!("{}{},{:02}", if c < 0 { "-" } else { "" }, (c / 100).abs(), (c % 100).abs()),
        None => String::new(),
    }
}

pub(crate) fn csv_write(path: &str, header: &[&str], rows: Vec<Vec<String>>) -> R<usize> {
    let esc = |s: &str| {
        if s.contains([';', '"', '\n', '\r']) {
            format!("\"{}\"", s.replace('"', "\"\""))
        } else {
            s.to_string()
        }
    };
    let mut out = String::from("\u{FEFF}");
    out.push_str(&header.iter().map(|h| esc(h)).collect::<Vec<_>>().join(";"));
    out.push_str("\r\n");
    for r in &rows {
        out.push_str(&r.iter().map(|f| esc(f)).collect::<Vec<_>>().join(";"));
        out.push_str("\r\n");
    }
    let mut f = std::fs::File::create(path).map_err(|e| crate::db::AppError::Msg(format!("No se pudo crear el archivo: {e}")))?;
    f.write_all(out.as_bytes()).map_err(|e| crate::db::AppError::Msg(format!("No se pudo escribir el archivo: {e}")))?;
    Ok(rows.len())
}

// ======================= Repetidas =======================

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DuplicatesSummary {
    copies: i64,
    cards: i64,
    for_sale: i64,
    for_sale_cents: i64,
    for_trade: i64,
    reserved: i64,
    unassigned: i64,
    /// Valor estimado de los sobrantes según las valoraciones.
    value_cents: i64,
}

fn coll_filter(collection_id: Option<i64>) -> (&'static str, Vec<Value>) {
    match collection_id {
        Some(id) => (" AND c.collection_id = ?", vec![Value::Integer(id)]),
        None => ("", vec![]),
    }
}

#[tauri::command]
pub async fn duplicates_summary(state: State<'_, AppState>, collection_id: Option<i64>) -> R<DuplicatesSummary> {
    let conn = state.conn()?;
    let (f, p) = coll_filter(collection_id);
    let sql = format!(
        "WITH {RANKED}, {CUR_VAL}
         SELECT COUNT(*), COUNT(DISTINCT r.card_id),
                COALESCE(SUM(r.destination = 'venta'), 0), COALESCE(SUM(CASE WHEN r.destination = 'venta' THEN r.asking_price_cents END), 0),
                COALESCE(SUM(r.destination = 'cambio'), 0), COALESCE(SUM(r.destination = 'reservada'), 0),
                COALESCE(SUM(r.destination = 'coleccion'), 0), COALESCE(SUM(v.value_cents), 0)
         FROM ranked r JOIN cards c ON c.id = r.card_id LEFT JOIN cur_val v ON v.card_id = r.card_id WHERE r.rn > 1{f}"
    );
    Ok(conn.query_row(&sql, params_from_iter(p.iter()), |r| {
        Ok(DuplicatesSummary {
            copies: r.get(0)?,
            cards: r.get(1)?,
            for_sale: r.get(2)?,
            for_sale_cents: r.get(3)?,
            for_trade: r.get(4)?,
            reserved: r.get(5)?,
            unassigned: r.get(6)?,
            value_cents: r.get(7)?,
        })
    })?)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateRow {
    card_id: i64,
    number: String,
    name: String,
    card_type: String,
    collection: String,
    season: Option<String>,
    cover: Option<String>,
    /// Ejemplares sobrantes (sin contar el principal).
    qty: i64,
    copy_ids: Vec<i64>,
    conditions: Vec<String>,
    destinations: Vec<String>,
    /// Precio pedido por unidad si todos los sobrantes tienen el mismo; si no, None.
    asking_cents: Option<i64>,
    asking_mixed: bool,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct NameCursor {
    k: String,
    id: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicatePage {
    items: Vec<DuplicateRow>,
    next_cursor: Option<NameCursor>,
    total: i64,
}

fn duplicate_rows(conn: &Connection, collection_id: Option<i64>, cursor: Option<NameCursor>, limit: Option<i64>) -> R<(Vec<DuplicateRow>, Option<NameCursor>)> {
    let (f, mut p) = coll_filter(collection_id);
    let mut where_cursor = String::new();
    if let Some(c) = &cursor {
        where_cursor = " AND (lower(COALESCE(pl.name, c.title, '')), c.id) > (?, ?)".into();
        p.push(Value::Text(c.k.clone()));
        p.push(Value::Integer(c.id));
    }
    let lim = limit.map(|l| format!(" LIMIT {}", l + 1)).unwrap_or_default();
    let sql = format!(
        "SELECT c.id, c.number, COALESCE(pl.name, c.title, 'Carta sin nombre'), c.card_type, co.name, co.season,
                (SELECT sha256 FROM photos WHERE id = c.cover_photo_id), lower(COALESCE(pl.name, c.title, ''))
         FROM cards c JOIN collections co ON co.id = c.collection_id LEFT JOIN players pl ON pl.id = c.player_id
         WHERE (SELECT COUNT(*) FROM copies cp WHERE cp.card_id = c.id AND cp.disposed_at IS NULL) > 1{f}{where_cursor}
         ORDER BY lower(COALESCE(pl.name, c.title, '')), c.id{lim}"
    );
    let mut cards: Vec<(DuplicateRow, String)> = conn
        .prepare(&sql)?
        .query_map(params_from_iter(p.iter()), |r| {
            Ok((
                DuplicateRow {
                    card_id: r.get(0)?,
                    number: r.get(1)?,
                    name: r.get(2)?,
                    card_type: r.get(3)?,
                    collection: r.get(4)?,
                    season: r.get(5)?,
                    cover: r.get(6)?,
                    qty: 0,
                    copy_ids: vec![],
                    conditions: vec![],
                    destinations: vec![],
                    asking_cents: None,
                    asking_mixed: false,
                },
                r.get(7)?,
            ))
        })?
        .collect::<Result<_, _>>()?;
    let next = match limit {
        Some(l) if cards.len() as i64 > l => {
            cards.truncate(l as usize);
            cards.last().map(|(row, k)| NameCursor { k: k.clone(), id: row.card_id })
        }
        _ => None,
    };
    if cards.is_empty() {
        return Ok((vec![], None));
    }
    let ids: Vec<Value> = cards.iter().map(|(c, _)| Value::Integer(c.card_id)).collect();
    let ph = vec!["?"; ids.len()].join(",");
    let sql = format!(
        "WITH {RANKED} SELECT card_id, id, condition, destination, asking_price_cents FROM ranked
         WHERE rn > 1 AND card_id IN ({ph}) ORDER BY card_id, rn"
    );
    let mut by_card: HashMap<i64, Vec<(i64, String, String, Option<i64>)>> = HashMap::new();
    let mut st = conn.prepare(&sql)?;
    let mut rows = st.query(params_from_iter(ids.iter()))?;
    while let Some(r) = rows.next()? {
        by_card.entry(r.get(0)?).or_default().push((r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?));
    }
    let items = cards
        .into_iter()
        .map(|(mut row, _)| {
            let cps = by_card.remove(&row.card_id).unwrap_or_default();
            row.qty = cps.len() as i64;
            row.copy_ids = cps.iter().map(|c| c.0).collect();
            for (_, cond, dest, _) in &cps {
                if !row.conditions.contains(cond) {
                    row.conditions.push(cond.clone());
                }
                if !row.destinations.contains(dest) {
                    row.destinations.push(dest.clone());
                }
            }
            let prices: Vec<Option<i64>> = cps.iter().map(|c| c.3).collect();
            row.asking_mixed = prices.windows(2).any(|w| w[0] != w[1]);
            row.asking_cents = if row.asking_mixed { None } else { prices.first().copied().flatten() };
            row
        })
        .collect();
    Ok((items, next))
}

#[tauri::command]
pub async fn duplicates_list(
    state: State<'_, AppState>,
    collection_id: Option<i64>,
    cursor: Option<NameCursor>,
    limit: Option<i64>,
) -> R<DuplicatePage> {
    let conn = state.conn()?;
    let (items, next_cursor) = duplicate_rows(&conn, collection_id, cursor, Some(limit.unwrap_or(50).clamp(1, 500)))?;
    let (f, p) = coll_filter(collection_id);
    let total = conn.query_row(
        &format!(
            "SELECT COUNT(*) FROM cards c WHERE (SELECT COUNT(*) FROM copies cp WHERE cp.card_id = c.id AND cp.disposed_at IS NULL) > 1{f}"
        ),
        params_from_iter(p.iter()),
        |r| r.get(0),
    )?;
    Ok(DuplicatePage { items, next_cursor, total })
}

fn check_ids(ids: &[i64]) -> R<String> {
    if ids.is_empty() {
        return err("No hay ejemplares seleccionados");
    }
    if ids.len() > 5000 {
        return err("Demasiados ejemplares en una sola operación");
    }
    Ok(vec!["?"; ids.len()].join(","))
}

#[tauri::command]
pub async fn copies_set_destination(state: State<'_, AppState>, ids: Vec<i64>, destination: String) -> R<usize> {
    if !DESTINATIONS.contains(&destination.as_str()) {
        return err(format!("Destino no válido: {destination}"));
    }
    let ph = check_ids(&ids)?;
    let mut conn = state.conn()?;
    let tx = conn.transaction()?;
    let mut p: Vec<Value> = vec![Value::Text(destination)];
    p.extend(ids.iter().map(|i| Value::Integer(*i)));
    let n = tx.execute(
        &format!("UPDATE copies SET destination = ? WHERE disposed_at IS NULL AND id IN ({ph})"),
        params_from_iter(p.iter()),
    )?;
    tx.commit()?;
    Ok(n)
}

#[tauri::command]
pub async fn copies_set_price(state: State<'_, AppState>, ids: Vec<i64>, cents: Option<i64>) -> R<usize> {
    if matches!(cents, Some(c) if c < 0) {
        return err("El precio no puede ser negativo");
    }
    let ph = check_ids(&ids)?;
    let mut conn = state.conn()?;
    let tx = conn.transaction()?;
    let mut p: Vec<Value> = vec![cents.map(Value::Integer).unwrap_or(Value::Null)];
    p.extend(ids.iter().map(|i| Value::Integer(*i)));
    let n = tx.execute(
        &format!("UPDATE copies SET asking_price_cents = ? WHERE disposed_at IS NULL AND id IN ({ph})"),
        params_from_iter(p.iter()),
    )?;
    tx.commit()?;
    Ok(n)
}

#[tauri::command]
pub async fn copies_dispose_bulk(state: State<'_, AppState>, ids: Vec<i64>, reason: Option<String>) -> R<usize> {
    let ph = check_ids(&ids)?;
    let mut conn = state.conn()?;
    let tx = conn.transaction()?;
    let p: Vec<Value> = ids.iter().map(|i| Value::Integer(*i)).collect();
    let cards: Vec<(i64, i64)> = tx
        .prepare(&format!(
            "SELECT card_id, COUNT(*) FROM copies WHERE disposed_at IS NULL AND id IN ({ph}) GROUP BY card_id"
        ))?
        .query_map(params_from_iter(p.iter()), |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<Result<_, _>>()?;
    let mut p2 = vec![Value::Text(now())];
    p2.extend(p);
    let n = tx.execute(
        &format!("UPDATE copies SET disposed_at = ? WHERE disposed_at IS NULL AND id IN ({ph})"),
        params_from_iter(p2.iter()),
    )?;
    let reason = reason.map(|r| r.trim().to_string()).filter(|r| !r.is_empty()).map(|r| format!(" · {r}")).unwrap_or_default();
    for (card_id, k) in cards {
        let what = if k == 1 { "Ejemplar dado de baja".to_string() } else { format!("{k} ejemplares dados de baja") };
        log_history(&tx, "card", Some(card_id), "copy_disposed", &format!("{what}{reason}"))?;
    }
    tx.commit()?;
    Ok(n)
}

const DEST_LABEL: [(&str, &str); 4] =
    [("coleccion", "Sin asignar"), ("venta", "En venta"), ("cambio", "Para cambio"), ("reservada", "Reservada")];

fn dest_label(d: &str) -> &str {
    DEST_LABEL.iter().find(|(k, _)| *k == d).map(|(_, v)| *v).unwrap_or(d)
}

#[tauri::command]
pub async fn duplicates_export_csv(state: State<'_, AppState>, path: String, collection_id: Option<i64>) -> R<usize> {
    let conn = state.conn()?;
    let (rows, _) = duplicate_rows(&conn, collection_id, None, None)?;
    let data = rows
        .into_iter()
        .map(|r| {
            vec![
                r.name,
                r.number,
                r.card_type,
                format!("{} {}", r.collection, r.season.unwrap_or_default()).trim().to_string(),
                r.conditions.join(", "),
                r.qty.to_string(),
                if r.asking_mixed { "Varios".into() } else { eur(r.asking_cents) },
                r.destinations.iter().map(|d| dest_label(d)).collect::<Vec<_>>().join(", "),
            ]
        })
        .collect();
    csv_write(&path, &["Carta", "Número", "Tipo", "Colección", "Estado", "Sobrantes", "Precio unidad (€)", "Destino"], data)
}

// ======================= Wantlist =======================

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WantItem {
    card_id: i64,
    number: String,
    name: String,
    card_type: String,
    collection: String,
    season: Option<String>,
    cover: Option<String>,
    priority: i64,
    max_price_cents: Option<i64>,
    last_seen_cents: Option<i64>,
    notes: Option<String>,
    added_at: String,
    owned: i64,
}

fn want_rows(conn: &Connection, priority: Option<i64>) -> R<Vec<WantItem>> {
    Ok(conn
        .prepare(
            "SELECT c.id, c.number, COALESCE(pl.name, c.title, 'Carta sin nombre'), c.card_type, co.name, co.season,
                    (SELECT sha256 FROM photos WHERE id = c.cover_photo_id),
                    w.priority, w.max_price_cents, w.last_seen_cents, w.notes, w.added_at,
                    (SELECT COUNT(*) FROM copies cp WHERE cp.card_id = c.id AND cp.disposed_at IS NULL)
             FROM wantlist w JOIN cards c ON c.id = w.card_id
             JOIN collections co ON co.id = c.collection_id LEFT JOIN players pl ON pl.id = c.player_id
             WHERE ?1 IS NULL OR w.priority = ?1
             ORDER BY w.priority, w.added_at DESC, c.id",
        )?
        .query_map([priority], |r| {
            Ok(WantItem {
                card_id: r.get(0)?,
                number: r.get(1)?,
                name: r.get(2)?,
                card_type: r.get(3)?,
                collection: r.get(4)?,
                season: r.get(5)?,
                cover: r.get(6)?,
                priority: r.get(7)?,
                max_price_cents: r.get(8)?,
                last_seen_cents: r.get(9)?,
                notes: r.get(10)?,
                added_at: r.get(11)?,
                owned: r.get(12)?,
            })
        })?
        .collect::<Result<_, _>>()?)
}

#[tauri::command]
pub async fn wantlist_list(state: State<'_, AppState>, priority: Option<i64>) -> R<Vec<WantItem>> {
    let conn = state.conn()?;
    want_rows(&conn, priority)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WantCounts {
    todas: i64,
    alta: i64,
    media: i64,
    baja: i64,
    budget_cents: i64,
}

#[tauri::command]
pub async fn wantlist_counts(state: State<'_, AppState>) -> R<WantCounts> {
    let conn = state.conn()?;
    Ok(conn.query_row(
        "SELECT COUNT(*), COALESCE(SUM(priority = 1), 0), COALESCE(SUM(priority = 2), 0), COALESCE(SUM(priority = 3), 0),
                COALESCE(SUM(max_price_cents), 0) FROM wantlist",
        [],
        |r| Ok(WantCounts { todas: r.get(0)?, alta: r.get(1)?, media: r.get(2)?, baja: r.get(3)?, budget_cents: r.get(4)? }),
    )?)
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WantEntry {
    pub card_id: i64,
    pub priority: i64,
    pub max_price_cents: Option<i64>,
    pub last_seen_cents: Option<i64>,
    pub notes: Option<String>,
    #[serde(default)]
    pub added_at: Option<String>,
}

pub fn want_entry(conn: &Connection, card_id: i64) -> R<Option<WantEntry>> {
    Ok(conn
        .query_row(
            "SELECT card_id, priority, max_price_cents, last_seen_cents, notes, added_at FROM wantlist WHERE card_id = ?1",
            [card_id],
            |r| {
                Ok(WantEntry {
                    card_id: r.get(0)?,
                    priority: r.get(1)?,
                    max_price_cents: r.get(2)?,
                    last_seen_cents: r.get(3)?,
                    notes: r.get(4)?,
                    added_at: r.get(5)?,
                })
            },
        )
        .optional()?)
}

const PRIO: [&str; 3] = ["alta", "media", "baja"];

#[tauri::command]
pub async fn wantlist_save(state: State<'_, AppState>, input: WantEntry) -> R<()> {
    if !(1..=3).contains(&input.priority) {
        return err("Prioridad no válida");
    }
    if [input.max_price_cents, input.last_seen_cents].iter().any(|v| matches!(v, Some(c) if *c < 0)) {
        return err("Los importes no pueden ser negativos");
    }
    let notes = input.notes.map(|n| n.trim().to_string()).filter(|n| !n.is_empty());
    let conn = state.conn()?;
    if !crate::db::exists(&conn, "SELECT 1 FROM cards WHERE id = ?1", input.card_id)? {
        return err("La carta no existe");
    }
    let existed = want_entry(&conn, input.card_id)?.is_some();
    conn.execute(
        "INSERT INTO wantlist (card_id, priority, max_price_cents, last_seen_cents, notes, added_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(card_id) DO UPDATE SET priority = excluded.priority, max_price_cents = excluded.max_price_cents,
           last_seen_cents = excluded.last_seen_cents, notes = excluded.notes",
        params![input.card_id, input.priority, input.max_price_cents, input.last_seen_cents, notes, now()],
    )?;
    if !existed {
        let p = PRIO[(input.priority - 1) as usize];
        log_history(&conn, "card", Some(input.card_id), "want_added", &format!("Añadida a la wantlist con prioridad {p}"))?;
    }
    Ok(())
}

#[tauri::command]
pub async fn wantlist_remove(state: State<'_, AppState>, card_id: i64) -> R<()> {
    let conn = state.conn()?;
    if conn.execute("DELETE FROM wantlist WHERE card_id = ?1", [card_id])? > 0 {
        log_history(&conn, "card", Some(card_id), "want_removed", "Retirada de la wantlist")?;
    }
    Ok(())
}

/// Al conseguir una carta (alta de ejemplar) sale de la wantlist automáticamente.
pub fn fulfil_if_wanted(conn: &Connection, card_id: i64) -> R<()> {
    if conn.execute("DELETE FROM wantlist WHERE card_id = ?1", [card_id])? > 0 {
        log_history(conn, "card", Some(card_id), "want_fulfilled", "Retirada de la wantlist: conseguida")?;
    }
    Ok(())
}

#[tauri::command]
pub async fn wantlist_export_csv(state: State<'_, AppState>, path: String) -> R<usize> {
    let conn = state.conn()?;
    let data = want_rows(&conn, None)?
        .into_iter()
        .map(|w| {
            vec![
                w.name,
                w.number,
                w.card_type,
                format!("{} {}", w.collection, w.season.unwrap_or_default()).trim().to_string(),
                PRIO[(w.priority.clamp(1, 3) - 1) as usize].to_string(),
                eur(w.max_price_cents),
                eur(w.last_seen_cents),
                w.notes.unwrap_or_default(),
            ]
        })
        .collect();
    csv_write(&path, &["Carta", "Número", "Tipo", "Colección", "Prioridad", "Pago máx. (€)", "Último visto (€)", "Notas"], data)
}
