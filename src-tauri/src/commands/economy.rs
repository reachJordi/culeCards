//! Economía: transacciones (compra, venta, cambio), valoraciones e instantáneas mensuales del valor.
//!
//! Convenciones:
//! - `transactions.amount_cents`: negativo = gasto, positivo = ingreso.
//! - `transaction_items.amount_cents`: reparto del importe por ejemplar (coste de entrada o precio de salida).
//! - Valor vigente de una carta = su valoración más reciente (por fecha y, a igualdad, la última anotada).
//! - `value_snapshots` guarda solo meses ya cerrados; se calculan una vez (con los datos tal como estaban
//!   al final de ese mes) y no se recalculan. El mes en curso siempre se calcula en vivo.

use super::cards::insert_copy;
use super::market::{csv_write, eur};
use super::photos::{collect_orphans, photo_ids_for_copy, remove_orphan_files};
use crate::db::{check_date, clean, err, fmt_eur, log_history, log_history_amount, now, today, R};
use crate::AppState;
use chrono::Datelike;
use rusqlite::types::Value;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use tauri::State;

/// Valoración vigente por carta (las valoraciones por ejemplar no se usan todavía).
pub const CUR_VAL: &str = "cur_val AS (
  SELECT card_id, value_cents FROM (
    SELECT card_id, value_cents,
           ROW_NUMBER() OVER (PARTITION BY card_id ORDER BY valued_at DESC, id DESC) AS rn
    FROM valuations WHERE copy_id IS NULL) WHERE rn = 1)";

const KINDS: [&str; 3] = ["compra", "venta", "cambio"];
const MAX_CENTS: i64 = 10_000_000_000; // 100 millones de euros

fn kind_label(k: &str) -> &'static str {
    match k {
        "compra" => "Compra",
        "venta" => "Venta",
        _ => "Cambio",
    }
}

fn card_label(conn: &Connection, card_id: i64) -> R<String> {
    Ok(conn
        .query_row(
            "SELECT COALESCE(p.name, c.title, 'Carta sin nombre') || ' · ' || c.card_type
             FROM cards c LEFT JOIN players p ON p.id = c.player_id WHERE c.id = ?1",
            [card_id],
            |r| r.get(0),
        )
        .optional()?
        .unwrap_or_else(|| "Carta".into()))
}

/// Reparte `total` entre `n` partes enteras que suman exactamente `total`.
fn split(total: i64, n: usize) -> Vec<i64> {
    if n == 0 {
        return vec![];
    }
    let base = total / n as i64;
    let rest = (total % n as i64) as usize;
    (0..n).map(|i| base + if i < rest { 1 } else { 0 }).collect()
}

fn ph(n: usize) -> String {
    vec!["?"; n].join(",")
}

// ======================= Transacciones =======================

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TxIncoming {
    card_id: i64,
    condition: Option<String>,
    location: Option<String>,
    cost_cents: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TxInput {
    id: Option<i64>,
    kind: String,
    occurred_at: String,
    counterparty: Option<String>,
    concept: Option<String>,
    amount_cents: i64,
    notes: Option<String>,
    #[serde(default)]
    out_copy_ids: Vec<i64>,
    #[serde(default)]
    incoming: Vec<TxIncoming>,
}

fn check_amount(kind: &str, amount: i64) -> R<()> {
    if amount.abs() > MAX_CENTS {
        return err("Importe demasiado grande");
    }
    match kind {
        "compra" if amount > 0 => err("En una compra el importe es un gasto"),
        "venta" if amount < 0 => err("En una venta el importe es un ingreso"),
        _ => Ok(()),
    }
}

/// Registra la compra de un único ejemplar recién creado (desde «Añadir ejemplar» con coste).
pub fn record_purchase(
    conn: &Connection,
    card_id: i64,
    copy_id: i64,
    cost_cents: i64,
    date: Option<&str>,
    counterparty: Option<String>,
) -> R<i64> {
    if cost_cents > MAX_CENTS {
        return err("Importe demasiado grande");
    }
    let date = date.map(str::to_string).unwrap_or_else(today);
    check_date(&date)?;
    let concept = card_label(conn, card_id)?;
    conn.execute(
        "INSERT INTO transactions (kind, occurred_at, counterparty, concept, amount_cents, created_at)
         VALUES ('compra', ?1, ?2, ?3, ?4, ?5)",
        params![date, counterparty, concept, -cost_cents, now()],
    )?;
    let tx_id = conn.last_insert_rowid();
    conn.execute(
        "INSERT INTO transaction_items (transaction_id, copy_id, direction, amount_cents) VALUES (?1, ?2, 'in', ?3)",
        params![tx_id, copy_id, cost_cents],
    )?;
    log_tx(conn, tx_id, "compra", &concept, counterparty.as_deref(), -cost_cents)?;
    Ok(tx_id)
}

fn log_tx(conn: &Connection, tx_id: i64, kind: &str, concept: &str, counterparty: Option<&str>, amount: i64) -> R<()> {
    let who = counterparty.map(|c| format!(" · {c}")).unwrap_or_default();
    log_history_amount(
        conn,
        "transaction",
        Some(tx_id),
        &format!("tx_{kind}"),
        &format!("{concept}{who}"),
        Some(amount),
    )
}

#[tauri::command]
pub async fn transaction_save(state: State<'_, AppState>, input: TxInput) -> R<i64> {
    if !KINDS.contains(&input.kind.as_str()) {
        return err(format!("Tipo de transacción no válido: {}", input.kind));
    }
    check_date(&input.occurred_at)?;
    check_amount(&input.kind, input.amount_cents)?;
    let counterparty = clean(input.counterparty);
    let notes = clean(input.notes);
    let concept_in = clean(input.concept);
    let mut conn = state.conn()?;

    if let Some(id) = input.id {
        return update_header(&mut conn, id, &input.kind, &input.occurred_at, counterparty, concept_in, input.amount_cents, notes);
    }

    // ---- Alta ----
    let mut out_ids = input.out_copy_ids.clone();
    out_ids.sort_unstable();
    out_ids.dedup();
    let incoming = input.incoming;
    match input.kind.as_str() {
        "compra" if !out_ids.is_empty() => return err("En una compra no salen ejemplares"),
        "venta" if !incoming.is_empty() => return err("En una venta no entran ejemplares"),
        _ => {}
    }
    if out_ids.len() + incoming.len() > 5000 {
        return err("Demasiados ejemplares en una sola transacción");
    }
    for i in &incoming {
        let cond = i.condition.as_deref().unwrap_or("Perfecta");
        if !["Perfecta", "Buena", "Con defectos"].contains(&cond) {
            return err(format!("Estado no válido: {cond}"));
        }
        if matches!(i.cost_cents, Some(c) if !(0..=MAX_CENTS).contains(&c)) {
            return err("El coste de un ejemplar no puede ser negativo");
        }
    }
    if concept_in.is_none() && out_ids.is_empty() && incoming.is_empty() {
        return err("Indica un concepto o añade los ejemplares que entran o salen");
    }

    let tx = conn.transaction()?;
    // Ejemplares que salen: deben seguir en tu poder.
    let out: Vec<(i64, i64)> = if out_ids.is_empty() {
        vec![]
    } else {
        let p: Vec<Value> = out_ids.iter().map(|i| Value::Integer(*i)).collect();
        tx.prepare(&format!(
            "SELECT id, card_id FROM copies WHERE disposed_at IS NULL AND id IN ({}) ORDER BY card_id, id",
            ph(p.len())
        ))?
        .query_map(params_from_iter(p.iter()), |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<Result<_, _>>()?
    };
    if out.len() != out_ids.len() {
        return err("Algún ejemplar seleccionado ya no está en tu colección");
    }
    for i in &incoming {
        if !crate::db::exists(&tx, "SELECT 1 FROM cards WHERE id = ?1", i.card_id)? {
            return err("Alguna de las cartas que entran no existe");
        }
    }

    let concept = match concept_in {
        Some(c) => c,
        None => auto_concept(&tx, &input.kind, &out, &incoming)?,
    };
    let amount = input.amount_cents;
    tx.execute(
        "INSERT INTO transactions (kind, occurred_at, counterparty, concept, amount_cents, notes, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![input.kind, input.occurred_at, counterparty, concept, amount, notes, now()],
    )?;
    let tx_id = tx.last_insert_rowid();
    let label = kind_label(&input.kind).to_lowercase();

    // Coste de los que entran: el indicado, o el reparto de lo pagado que no se haya asignado.
    let explicit: i64 = incoming.iter().filter_map(|i| i.cost_cents).sum();
    let unassigned = incoming.iter().filter(|i| i.cost_cents.is_none()).count();
    let mut shares = if amount < 0 { split((-amount - explicit).max(0), unassigned) } else { vec![] }.into_iter();
    for i in incoming {
        let cost = i.cost_cents.or_else(|| shares.next());
        let suffix = match cost {
            Some(c) => format!(" · {label} {}", fmt_eur(c)),
            None => format!(" · {label}"),
        };
        let copy_id = insert_copy(
            &tx,
            i.card_id,
            i.condition.unwrap_or_else(|| "Perfecta".into()),
            clean(i.location),
            "coleccion".into(),
            None,
            Some(input.occurred_at.clone()),
            None,
            &suffix,
        )?;
        tx.execute(
            "INSERT INTO transaction_items (transaction_id, copy_id, direction, amount_cents) VALUES (?1, ?2, 'in', ?3)",
            params![tx_id, copy_id, cost],
        )?;
    }

    // Los que salen: se dan de baja y reciben su parte de lo cobrado.
    let out_shares = if amount > 0 { split(amount, out.len()).into_iter().map(Some).collect() } else { vec![None; out.len()] };
    let ts = now();
    let mut per_card: BTreeMap<i64, (i64, i64)> = BTreeMap::new();
    for ((copy_id, card_id), share) in out.iter().zip(out_shares) {
        tx.execute("UPDATE copies SET disposed_at = ?1 WHERE id = ?2", params![ts, copy_id])?;
        tx.execute(
            "INSERT INTO transaction_items (transaction_id, copy_id, direction, amount_cents) VALUES (?1, ?2, 'out', ?3)",
            params![tx_id, copy_id, share],
        )?;
        let e = per_card.entry(*card_id).or_default();
        e.0 += 1;
        e.1 += share.unwrap_or(0);
    }
    let verb = if input.kind == "venta" { ("vendido", "vendidos") } else { ("cambiado", "cambiados") };
    for (card_id, (n, cents)) in per_card {
        let what = if n == 1 { format!("Ejemplar {}", verb.0) } else { format!("{n} ejemplares {}", verb.1) };
        let money = if cents > 0 { format!(" ({})", fmt_eur(cents)) } else { String::new() };
        log_history(&tx, "card", Some(card_id), "copy_disposed", &format!("{what}{money}"))?;
    }
    log_tx(&tx, tx_id, &input.kind, &concept, counterparty.as_deref(), amount)?;
    tx.commit()?;
    Ok(tx_id)
}

fn auto_concept(conn: &Connection, kind: &str, out: &[(i64, i64)], incoming: &[TxIncoming]) -> R<String> {
    let single = |card_id: i64| card_label(conn, card_id);
    Ok(match (out.len(), incoming.len()) {
        (0, 1) => single(incoming[0].card_id)?,
        (1, 0) => single(out[0].1)?,
        (0, n) => format!("{n} cartas"),
        (n, 0) => format!("Lote de {n} cartas"),
        (o, i) if kind == "cambio" => {
            let a = if i == 1 { single(incoming[0].card_id)? } else { format!("{i} cartas") };
            format!("{a} por {o} {}", if o == 1 { "carta" } else { "cartas" })
        }
        (o, i) => format!("{} cartas", o + i),
    })
}

#[allow(clippy::too_many_arguments)]
fn update_header(
    conn: &mut Connection,
    id: i64,
    kind: &str,
    date: &str,
    counterparty: Option<String>,
    concept: Option<String>,
    amount: i64,
    notes: Option<String>,
) -> R<i64> {
    let tx = conn.transaction()?;
    let old: Option<(String, i64, String)> = tx
        .query_row("SELECT kind, amount_cents, concept FROM transactions WHERE id = ?1", [id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get::<_, Option<String>>(2)?.unwrap_or_default()))
        })
        .optional()?;
    let Some((old_kind, old_amount, old_concept)) = old else { return err("La transacción no existe") };
    if old_kind != kind {
        return err("No se puede cambiar el tipo de una transacción ya registrada");
    }
    let concept = concept.unwrap_or(old_concept);
    tx.execute(
        "UPDATE transactions SET occurred_at = ?1, counterparty = ?2, concept = ?3, amount_cents = ?4, notes = ?5 WHERE id = ?6",
        params![date, counterparty, concept, amount, notes, id],
    )?;
    // Los ejemplares que entraron toman la nueva fecha de adquisición.
    tx.execute(
        "UPDATE copies SET acquired_at = ?1 WHERE id IN
           (SELECT copy_id FROM transaction_items WHERE transaction_id = ?2 AND direction = 'in' AND copy_id IS NOT NULL)",
        params![date, id],
    )?;
    if amount != old_amount {
        // Nuevo importe: se reparte de nuevo a partes iguales.
        for (dir, total) in [("in", if amount < 0 { Some(-amount) } else { None }), ("out", if amount > 0 { Some(amount) } else { None })] {
            let items: Vec<i64> = tx
                .prepare("SELECT id FROM transaction_items WHERE transaction_id = ?1 AND direction = ?2 ORDER BY id")?
                .query_map(params![id, dir], |r| r.get(0))?
                .collect::<Result<_, _>>()?;
            let shares: Vec<Option<i64>> = match total {
                Some(t) => split(t, items.len()).into_iter().map(Some).collect(),
                None => vec![None; items.len()],
            };
            for (item, share) in items.iter().zip(shares) {
                tx.execute("UPDATE transaction_items SET amount_cents = ?1 WHERE id = ?2", params![share, item])?;
            }
        }
    }
    log_history_amount(&tx, "transaction", Some(id), "tx_updated", &format!("Transacción editada · {concept}"), Some(amount))?;
    tx.commit()?;
    Ok(id)
}

/// Elimina una transacción. Con `undo`, deshace también sus movimientos: borra los ejemplares que
/// entraron y devuelve a la colección los que salieron.
#[tauri::command]
pub async fn transaction_delete(state: State<'_, AppState>, id: i64, undo: bool) -> R<()> {
    let files = {
        let mut conn = state.conn()?;
        let tx = conn.transaction()?;
        let concept: Option<String> = tx
            .query_row("SELECT COALESCE(concept, '') FROM transactions WHERE id = ?1", [id], |r| r.get(0))
            .optional()?;
        let Some(concept) = concept else { return err("La transacción no existe") };
        let mut photo_ids = vec![];
        if undo {
            let items: Vec<(i64, String, i64)> = tx
                .prepare(
                    "SELECT ti.copy_id, ti.direction, cp.card_id FROM transaction_items ti
                     JOIN copies cp ON cp.id = ti.copy_id WHERE ti.transaction_id = ?1",
                )?
                .query_map([id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                .collect::<Result<_, _>>()?;
            for (copy_id, dir, card_id) in items {
                if dir == "in" {
                    photo_ids.extend(photo_ids_for_copy(&tx, copy_id)?);
                    tx.execute("DELETE FROM copies WHERE id = ?1", [copy_id])?;
                    log_history(&tx, "card", Some(card_id), "copy_deleted", "Ejemplar eliminado al deshacer una transacción")?;
                } else {
                    tx.execute("UPDATE copies SET disposed_at = NULL WHERE id = ?1", [copy_id])?;
                    log_history(&tx, "card", Some(card_id), "copy_updated", "Ejemplar recuperado al deshacer una transacción")?;
                }
            }
        }
        tx.execute("DELETE FROM transactions WHERE id = ?1", [id])?;
        log_history(&tx, "transaction", None, "tx_deleted", &format!("Transacción eliminada · {concept}"))?;
        let files = collect_orphans(&tx, &photo_ids)?;
        tx.commit()?;
        files
    };
    remove_orphan_files(&state.paths.data_dir, &files);
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TxRow {
    id: i64,
    kind: String,
    occurred_at: String,
    counterparty: Option<String>,
    concept: Option<String>,
    amount_cents: i64,
    notes: Option<String>,
    copies_in: i64,
    copies_out: i64,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct TxCursor {
    k: String,
    id: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TxPage {
    items: Vec<TxRow>,
    next_cursor: Option<TxCursor>,
    total: i64,
}

/// Primer día del periodo: `12m` (últimos 12 meses, incluido el actual), `year` (año natural) o `all`.
fn period_start(period: &str) -> Option<String> {
    let t = chrono::Local::now().date_naive();
    match period {
        "year" => Some(format!("{}-01-01", t.year())),
        "all" => None,
        _ => {
            let (y, m) = month_add(t.year(), t.month(), -11);
            Some(format!("{y:04}-{m:02}-01"))
        }
    }
}

fn month_add(y: i32, m: u32, delta: i32) -> (i32, u32) {
    let idx = y * 12 + (m as i32 - 1) + delta;
    (idx.div_euclid(12), (idx.rem_euclid(12) + 1) as u32)
}

fn tx_filter(kind: &Option<String>, period: &str) -> (String, Vec<Value>) {
    let mut w = vec!["1 = 1".to_string()];
    let mut p = vec![];
    if let Some(k) = kind.as_deref().filter(|k| KINDS.contains(k)) {
        w.push("t.kind = ?".into());
        p.push(Value::Text(k.into()));
    }
    if let Some(from) = period_start(period) {
        w.push("t.occurred_at >= ?".into());
        p.push(Value::Text(from));
    }
    (w.join(" AND "), p)
}

const TX_COLS: &str = "t.id, t.kind, t.occurred_at, t.counterparty, t.concept, t.amount_cents, t.notes,
  (SELECT COUNT(*) FROM transaction_items i WHERE i.transaction_id = t.id AND i.direction = 'in'),
  (SELECT COUNT(*) FROM transaction_items i WHERE i.transaction_id = t.id AND i.direction = 'out')";

fn tx_row(r: &rusqlite::Row) -> rusqlite::Result<TxRow> {
    Ok(TxRow {
        id: r.get(0)?,
        kind: r.get(1)?,
        occurred_at: r.get(2)?,
        counterparty: r.get(3)?,
        concept: r.get(4)?,
        amount_cents: r.get(5)?,
        notes: r.get(6)?,
        copies_in: r.get(7)?,
        copies_out: r.get(8)?,
    })
}

#[tauri::command]
pub async fn transactions_list(
    state: State<'_, AppState>,
    kind: Option<String>,
    period: Option<String>,
    cursor: Option<TxCursor>,
    limit: Option<i64>,
) -> R<TxPage> {
    let conn = state.conn()?;
    let period = period.unwrap_or_else(|| "12m".into());
    let limit = limit.unwrap_or(50).clamp(1, 500);
    let (w, p) = tx_filter(&kind, &period);
    let total: i64 = conn.query_row(&format!("SELECT COUNT(*) FROM transactions t WHERE {w}"), params_from_iter(p.iter()), |r| r.get(0))?;
    let mut p2 = p.clone();
    let mut wc = w.clone();
    if let Some(c) = &cursor {
        wc.push_str(" AND (t.occurred_at, t.id) < (?, ?)");
        p2.push(Value::Text(c.k.clone()));
        p2.push(Value::Integer(c.id));
    }
    let mut items: Vec<TxRow> = conn
        .prepare(&format!(
            "SELECT {TX_COLS} FROM transactions t WHERE {wc} ORDER BY t.occurred_at DESC, t.id DESC LIMIT {}",
            limit + 1
        ))?
        .query_map(params_from_iter(p2.iter()), tx_row)?
        .collect::<Result<_, _>>()?;
    let next_cursor = if items.len() as i64 > limit {
        items.truncate(limit as usize);
        items.last().map(|t| TxCursor { k: t.occurred_at.clone(), id: t.id })
    } else {
        None
    };
    Ok(TxPage { items, next_cursor, total })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TxItemDto {
    id: i64,
    direction: String,
    amount_cents: Option<i64>,
    copy_id: Option<i64>,
    card_id: Option<i64>,
    name: Option<String>,
    number: Option<String>,
    card_type: Option<String>,
    collection: Option<String>,
    condition: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TxDetail {
    #[serde(flatten)]
    row: TxRow,
    items: Vec<TxItemDto>,
}

#[tauri::command]
pub async fn transaction_get(state: State<'_, AppState>, id: i64) -> R<TxDetail> {
    let conn = state.conn()?;
    let row = conn
        .query_row(&format!("SELECT {TX_COLS} FROM transactions t WHERE t.id = ?1"), [id], tx_row)
        .optional()?;
    let Some(row) = row else { return err("La transacción no existe") };
    let items = conn
        .prepare(
            "SELECT i.id, i.direction, i.amount_cents, i.copy_id, c.id, COALESCE(p.name, c.title, 'Carta sin nombre'),
                    c.number, c.card_type, co.name || COALESCE(' ' || co.season, ''), cp.condition
             FROM transaction_items i
             LEFT JOIN copies cp ON cp.id = i.copy_id
             LEFT JOIN cards c ON c.id = cp.card_id
             LEFT JOIN players p ON p.id = c.player_id
             LEFT JOIN collections co ON co.id = c.collection_id
             WHERE i.transaction_id = ?1 ORDER BY i.direction DESC, i.id",
        )?
        .query_map([id], |r| {
            Ok(TxItemDto {
                id: r.get(0)?,
                direction: r.get(1)?,
                amount_cents: r.get(2)?,
                copy_id: r.get(3)?,
                card_id: r.get(4)?,
                name: r.get(5)?,
                number: r.get(6)?,
                card_type: r.get(7)?,
                collection: r.get(8)?,
                condition: r.get(9)?,
            })
        })?
        .collect::<Result<_, _>>()?;
    Ok(TxDetail { row, items })
}

#[tauri::command]
pub async fn transaction_counterparties(state: State<'_, AppState>) -> R<Vec<String>> {
    let conn = state.conn()?;
    let rows = conn
        .prepare(
            "SELECT counterparty FROM transactions WHERE counterparty IS NOT NULL
             GROUP BY counterparty COLLATE NOCASE ORDER BY COUNT(*) DESC, MAX(occurred_at) DESC LIMIT 30",
        )?
        .query_map([], |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    Ok(rows)
}

#[tauri::command]
pub async fn transactions_export_csv(state: State<'_, AppState>, path: String, period: Option<String>, kind: Option<String>) -> R<usize> {
    let conn = state.conn()?;
    let (w, p) = tx_filter(&kind, period.as_deref().unwrap_or("all"));
    let rows: Vec<TxRow> = conn
        .prepare(&format!("SELECT {TX_COLS} FROM transactions t WHERE {w} ORDER BY t.occurred_at, t.id"))?
        .query_map(params_from_iter(p.iter()), tx_row)?
        .collect::<Result<_, _>>()?;
    let data = rows
        .into_iter()
        .map(|t| {
            vec![
                t.occurred_at,
                kind_label(&t.kind).to_string(),
                t.concept.unwrap_or_default(),
                t.counterparty.unwrap_or_default(),
                t.copies_in.to_string(),
                t.copies_out.to_string(),
                eur(Some(t.amount_cents)),
                t.notes.unwrap_or_default(),
            ]
        })
        .collect();
    csv_write(&path, &["Fecha", "Tipo", "Concepto", "Contraparte", "Entran", "Salen", "Importe (€)", "Notas"], data)
}

// ======================= Resumen y series =======================

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EconomySummary {
    invested_cents: i64,
    sold_cents: i64,
    invested_period_cents: i64,
    sold_period_cents: i64,
    transactions_period: i64,
    value_cents: i64,
    valued_cards: i64,
    owned_cards: i64,
    balance_cents: i64,
}

#[tauri::command]
pub async fn economy_summary(state: State<'_, AppState>, period: Option<String>) -> R<EconomySummary> {
    let conn = state.conn()?;
    let from = period_start(period.as_deref().unwrap_or("12m")).unwrap_or_default();
    let (inv, sold, inv_p, sold_p, n_p): (i64, i64, i64, i64, i64) = conn.query_row(
        "SELECT COALESCE(SUM(CASE WHEN amount_cents < 0 THEN -amount_cents END), 0),
                COALESCE(SUM(CASE WHEN amount_cents > 0 THEN amount_cents END), 0),
                COALESCE(SUM(CASE WHEN amount_cents < 0 AND occurred_at >= ?1 THEN -amount_cents END), 0),
                COALESCE(SUM(CASE WHEN amount_cents > 0 AND occurred_at >= ?1 THEN amount_cents END), 0),
                COALESCE(SUM(occurred_at >= ?1), 0)
         FROM transactions",
        [&from],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
    )?;
    let (value, valued, owned): (i64, i64, i64) = conn.query_row(
        &format!(
            "WITH {CUR_VAL}, owned AS (SELECT card_id, COUNT(*) AS n FROM copies WHERE disposed_at IS NULL GROUP BY card_id)
             SELECT COALESCE(SUM(v.value_cents * o.n), 0), COUNT(v.card_id), COUNT(*)
             FROM owned o LEFT JOIN cur_val v ON v.card_id = o.card_id"
        ),
        [],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    Ok(EconomySummary {
        invested_cents: inv,
        sold_cents: sold,
        invested_period_cents: inv_p,
        sold_period_cents: sold_p,
        transactions_period: n_p,
        value_cents: value,
        valued_cards: valued,
        owned_cards: owned,
        balance_cents: value + sold - inv,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonthFlow {
    /// 'AAAA-MM', o 'AAAA' cuando el historial completo es muy largo y se agrupa por años.
    month: String,
    buy_cents: i64,
    sell_cents: i64,
    count: i64,
}

#[tauri::command]
pub async fn economy_monthly(state: State<'_, AppState>, period: Option<String>) -> R<Vec<MonthFlow>> {
    let conn = state.conn()?;
    let period = period.unwrap_or_else(|| "12m".into());
    let t = chrono::Local::now().date_naive();
    let start = match period_start(&period) {
        Some(s) => s,
        None => conn
            .query_row("SELECT MIN(occurred_at) FROM transactions", [], |r| r.get::<_, Option<String>>(0))?
            .unwrap_or_else(|| format!("{:04}-{:02}-01", t.year(), t.month())),
    };
    let sy: i32 = start[0..4].parse().unwrap_or(t.year());
    let sm: u32 = start[5..7].parse().unwrap_or(1);
    let span = (t.year() * 12 + t.month() as i32) - (sy * 12 + sm as i32) + 1;
    let by_year = span > 36;
    let key_len = if by_year { 4 } else { 7 };

    let mut map: BTreeMap<String, MonthFlow> = BTreeMap::new();
    if by_year {
        for y in sy..=t.year() {
            map.insert(y.to_string(), MonthFlow { month: y.to_string(), buy_cents: 0, sell_cents: 0, count: 0 });
        }
    } else {
        for i in 0..span.max(1) {
            let (y, m) = month_add(sy, sm, i);
            let k = format!("{y:04}-{m:02}");
            map.insert(k.clone(), MonthFlow { month: k, buy_cents: 0, sell_cents: 0, count: 0 });
        }
    }
    let mut st = conn.prepare(&format!(
        "SELECT substr(occurred_at, 1, {key_len}),
                COALESCE(SUM(CASE WHEN amount_cents < 0 THEN -amount_cents END), 0),
                COALESCE(SUM(CASE WHEN amount_cents > 0 THEN amount_cents END), 0), COUNT(*)
         FROM transactions WHERE occurred_at >= ?1 GROUP BY 1"
    ))?;
    let mut rows = st.query([format!("{sy:04}-{sm:02}-01")])?;
    while let Some(r) = rows.next()? {
        let k: String = r.get(0)?;
        if let Some(e) = map.get_mut(&k) {
            e.buy_cents = r.get(1)?;
            e.sell_cents = r.get(2)?;
            e.count = r.get(3)?;
        }
    }
    Ok(map.into_values().collect())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TopCard {
    card_id: i64,
    name: String,
    number: String,
    card_type: String,
    collection: String,
    cover: Option<String>,
    value_cents: i64,
    copies: i64,
    /// Coste medio de los ejemplares en tu poder con coste conocido.
    cost_cents: Option<i64>,
}

#[tauri::command]
pub async fn top_value_cards(state: State<'_, AppState>, limit: Option<i64>) -> R<Vec<TopCard>> {
    let conn = state.conn()?;
    let sql = format!(
        "WITH {CUR_VAL},
         owned AS (SELECT card_id, COUNT(*) AS n FROM copies WHERE disposed_at IS NULL GROUP BY card_id),
         cost AS (SELECT cp.card_id, CAST(ROUND(AVG(ti.amount_cents)) AS INTEGER) AS c
                  FROM copies cp JOIN transaction_items ti ON ti.copy_id = cp.id AND ti.direction = 'in'
                  WHERE cp.disposed_at IS NULL AND ti.amount_cents IS NOT NULL GROUP BY cp.card_id)
         SELECT c.id, COALESCE(p.name, c.title, 'Carta sin nombre'), c.number, c.card_type,
                co.name || COALESCE(' ' || co.season, ''), (SELECT sha256 FROM photos WHERE id = c.cover_photo_id),
                v.value_cents, o.n, cost.c
         FROM cur_val v JOIN owned o ON o.card_id = v.card_id JOIN cards c ON c.id = v.card_id
         JOIN collections co ON co.id = c.collection_id LEFT JOIN players p ON p.id = c.player_id
         LEFT JOIN cost ON cost.card_id = c.id
         WHERE v.value_cents > 0
         ORDER BY v.value_cents DESC, c.id LIMIT ?1"
    );
    let rows = conn
        .prepare(&sql)?
        .query_map([limit.unwrap_or(5).clamp(1, 100)], |r| {
            Ok(TopCard {
                card_id: r.get(0)?,
                name: r.get(1)?,
                number: r.get(2)?,
                card_type: r.get(3)?,
                collection: r.get(4)?,
                cover: r.get(5)?,
                value_cents: r.get(6)?,
                copies: r.get(7)?,
                cost_cents: r.get(8)?,
            })
        })?
        .collect::<Result<_, _>>()?;
    Ok(rows)
}

// ----- Serie de valor mensual (Dashboard) -----

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValuePoint {
    month: String,
    value_cents: i64,
    cards: i64,
    copies: i64,
    /// true = mes en curso, calculado en vivo.
    live: bool,
}

/// Valor de la colección tal como estaba justo antes de `bound` ('AAAA-MM-01'; '9999' = ahora).
fn value_as_of(conn: &Connection, bound: &str) -> R<(i64, i64, i64)> {
    Ok(conn.query_row(
        "WITH v AS (
           SELECT card_id, value_cents FROM (
             SELECT card_id, value_cents,
                    ROW_NUMBER() OVER (PARTITION BY card_id ORDER BY valued_at DESC, id DESC) AS rn
             FROM valuations WHERE copy_id IS NULL AND valued_at < ?1) WHERE rn = 1),
         a AS (SELECT card_id FROM copies
               WHERE COALESCE(acquired_at, created_at) < ?1 AND (disposed_at IS NULL OR disposed_at >= ?1))
         SELECT COALESCE(SUM(v.value_cents), 0), COUNT(DISTINCT a.card_id), COUNT(*)
         FROM a LEFT JOIN v ON v.card_id = a.card_id",
        [bound],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?)
}

#[tauri::command]
pub async fn value_series(state: State<'_, AppState>, months: Option<i64>) -> R<Vec<ValuePoint>> {
    let conn = state.conn()?;
    let months = months.unwrap_or(12).clamp(1, 120) as i32;
    let first: Option<String> = conn.query_row("SELECT MIN(substr(valued_at, 1, 7)) FROM valuations", [], |r| r.get(0))?;
    let Some(first) = first else { return Ok(vec![]) };
    let t = chrono::Local::now().date_naive();
    let (cy, cm) = (t.year(), t.month());
    let fy: i32 = first[0..4].parse().unwrap_or(cy);
    let fm: u32 = first.get(5..7).and_then(|s| s.parse().ok()).unwrap_or(cm);
    let (wy, wm) = month_add(cy, cm, -(months - 1));
    let (mut y, mut m) = if (fy, fm) > (wy, wm) { (fy, fm) } else { (wy, wm) };
    if (y, m) > (cy, cm) {
        (y, m) = (cy, cm);
    }
    let mut out = vec![];
    while (y, m) < (cy, cm) {
        let key = format!("{y:04}-{m:02}");
        let stored: Option<(i64, i64, i64)> = conn
            .query_row(
                "SELECT total_value_cents, cards_count, copies_count FROM value_snapshots WHERE month = ?1",
                [&key],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let (v, c, n) = match stored {
            Some(s) => s,
            None => {
                let (ny, nm) = month_add(y, m, 1);
                let s = value_as_of(&conn, &format!("{ny:04}-{nm:02}-01"))?;
                conn.execute(
                    "INSERT OR IGNORE INTO value_snapshots (month, total_value_cents, cards_count, copies_count) VALUES (?1, ?2, ?3, ?4)",
                    params![key, s.0, s.1, s.2],
                )?;
                s
            }
        };
        out.push(ValuePoint { month: key, value_cents: v, cards: c, copies: n, live: false });
        (y, m) = month_add(y, m, 1);
    }
    let (v, c, n) = value_as_of(&conn, "9999")?;
    out.push(ValuePoint { month: format!("{cy:04}-{cm:02}"), value_cents: v, cards: c, copies: n, live: true });
    Ok(out)
}

// ======================= Valoraciones =======================

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValuationDto {
    id: i64,
    value_cents: i64,
    source: String,
    valued_at: String,
}

pub fn list_valuations(conn: &Connection, card_id: i64) -> R<Vec<ValuationDto>> {
    Ok(conn
        .prepare(
            "SELECT id, value_cents, source, valued_at FROM valuations
             WHERE card_id = ?1 AND copy_id IS NULL ORDER BY valued_at DESC, id DESC LIMIT 50",
        )?
        .query_map([card_id], |r| Ok(ValuationDto { id: r.get(0)?, value_cents: r.get(1)?, source: r.get(2)?, valued_at: r.get(3)? }))?
        .collect::<Result<_, _>>()?)
}

fn current_value(conn: &Connection, card_id: i64) -> R<Option<i64>> {
    Ok(conn
        .query_row(&format!("WITH {CUR_VAL} SELECT value_cents FROM cur_val WHERE card_id = ?1"), [card_id], |r| r.get(0))
        .optional()?)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValuationInput {
    card_id: i64,
    value_cents: i64,
    source: Option<String>,
    valued_at: Option<String>,
}

#[tauri::command]
pub async fn valuation_add(state: State<'_, AppState>, input: ValuationInput) -> R<i64> {
    if !(0..=MAX_CENTS).contains(&input.value_cents) {
        return err("La valoración no puede ser negativa");
    }
    let date = clean(input.valued_at).unwrap_or_else(today);
    check_date(&date)?;
    if date > today() {
        return err("La fecha de la valoración no puede ser futura");
    }
    let source = clean(input.source).unwrap_or_else(|| "Manual".into());
    if source.chars().count() > 120 {
        return err("El origen es demasiado largo");
    }
    let conn = state.conn()?;
    if !crate::db::exists(&conn, "SELECT 1 FROM cards WHERE id = ?1", input.card_id)? {
        return err("La carta no existe");
    }
    let before = current_value(&conn, input.card_id)?;
    conn.execute(
        "INSERT INTO valuations (card_id, value_cents, source, valued_at) VALUES (?1, ?2, ?3, ?4)",
        params![input.card_id, input.value_cents, source, date],
    )?;
    let id = conn.last_insert_rowid();
    let after = current_value(&conn, input.card_id)?;
    let text = match (before, after) {
        (Some(b), Some(a)) if b != a => format!("Valoración: {} → {}", fmt_eur(b), fmt_eur(a)),
        (None, Some(a)) => format!("Primera valoración: {}", fmt_eur(a)),
        _ => format!("Valoración anotada ({}, {date})", fmt_eur(input.value_cents)),
    };
    log_history_amount(&conn, "card", Some(input.card_id), "valued", &format!("{text} · {source}"), after)?;
    Ok(id)
}

#[tauri::command]
pub async fn valuation_delete(state: State<'_, AppState>, id: i64) -> R<()> {
    let conn = state.conn()?;
    let row: Option<(i64, i64)> = conn
        .query_row("SELECT card_id, value_cents FROM valuations WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    let Some((card_id, cents)) = row else { return err("La valoración no existe") };
    conn.execute("DELETE FROM valuations WHERE id = ?1", [id])?;
    log_history(&conn, "card", Some(card_id), "valuation_removed", &format!("Valoración eliminada ({})", fmt_eur(cents)))?;
    Ok(())
}
