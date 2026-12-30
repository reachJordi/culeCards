//! Cartas (catálogo), ejemplares y Biblioteca paginada con filtros.

use super::photos::{collect_orphans, list_photos, photo_ids_for_card, photo_ids_for_copy, remove_orphan_files, PhotoDto};
use super::custom::{values_for_card, ValueDto};
use super::economy::{list_valuations, record_purchase, ValuationDto, CUR_VAL};
use super::market::{fulfil_if_wanted, want_entry, WantEntry, COPY_ORDER};
use super::system::{read_history, ActivityItem};
use crate::db::{self, clean, err, is_fk_violation, is_unique_violation, log_history, now, required, R};
use crate::AppState;
use rusqlite::types::Value;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::State;

// ======================= Filtros =======================

#[derive(Deserialize, Default, Clone)]
#[serde(rename_all = "camelCase", default)]
pub struct CardFilters {
    status: Option<String>, // todas | tengo | rep | falta
    query: Option<String>,
    /// Temporadas de la colección; la cadena vacía equivale a «sin temporada».
    seasons: Vec<String>,
    collection_ids: Vec<i64>,
    publisher_ids: Vec<i64>,
    card_types: Vec<String>,
    conditions: Vec<String>,
    player_id: Option<i64>,
}

#[derive(Clone, Copy, PartialEq)]
enum Dim {
    Status,
    Season,
    Collection,
    Publisher,
    Type,
    Condition,
}

const FROM: &str = "FROM cards c
  JOIN collections co ON co.id = c.collection_id
  JOIN publishers pu ON pu.id = co.publisher_id
  LEFT JOIN players p ON p.id = c.player_id";

const ACTIVE: &str = "(SELECT COUNT(*) FROM copies cp WHERE cp.card_id = c.id AND cp.disposed_at IS NULL)";

fn placeholders(n: usize) -> String {
    vec!["?"; n].join(", ")
}

/// Construye las cláusulas WHERE; `skip` omite una dimensión (para las facetas).
fn build_where(f: &CardFilters, skip: Option<Dim>) -> (Vec<String>, Vec<Value>) {
    let mut w: Vec<String> = Vec::new();
    let mut p: Vec<Value> = Vec::new();

    if skip != Some(Dim::Status) {
        match f.status.as_deref() {
            Some("tengo") => w.push(format!("{ACTIVE} > 0")),
            Some("rep") => w.push(format!("{ACTIVE} > 1")),
            Some("falta") => w.push(format!("{ACTIVE} = 0")),
            _ => {}
        }
    }
    if let Some(q) = f.query.as_deref().and_then(db::fts_query) {
        w.push("c.id IN (SELECT rowid FROM cards_fts WHERE cards_fts MATCH ?)".into());
        p.push(Value::Text(q));
    }
    if let Some(pid) = f.player_id {
        w.push("c.player_id = ?".into());
        p.push(Value::Integer(pid));
    }
    if skip != Some(Dim::Season) && !f.seasons.is_empty() {
        w.push(format!("COALESCE(co.season, '') IN ({})", placeholders(f.seasons.len())));
        p.extend(f.seasons.iter().map(|v| Value::Text(v.clone())));
    }
    if skip != Some(Dim::Collection) && !f.collection_ids.is_empty() {
        w.push(format!("c.collection_id IN ({})", placeholders(f.collection_ids.len())));
        p.extend(f.collection_ids.iter().map(|v| Value::Integer(*v)));
    }
    if skip != Some(Dim::Publisher) && !f.publisher_ids.is_empty() {
        w.push(format!("co.publisher_id IN ({})", placeholders(f.publisher_ids.len())));
        p.extend(f.publisher_ids.iter().map(|v| Value::Integer(*v)));
    }
    if skip != Some(Dim::Type) && !f.card_types.is_empty() {
        w.push(format!("c.card_type IN ({})", placeholders(f.card_types.len())));
        p.extend(f.card_types.iter().map(|v| Value::Text(v.clone())));
    }
    if skip != Some(Dim::Condition) && !f.conditions.is_empty() {
        w.push(format!(
            "EXISTS (SELECT 1 FROM copies cp WHERE cp.card_id = c.id AND cp.disposed_at IS NULL AND cp.condition IN ({}))",
            placeholders(f.conditions.len())
        ));
        p.extend(f.conditions.iter().map(|v| Value::Text(v.clone())));
    }
    (w, p)
}

fn where_sql(w: &[String]) -> String {
    if w.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", w.join(" AND "))
    }
}

// ======================= Listado =======================

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CardListItem {
    id: i64,
    number: String,
    name: String,
    has_player: bool,
    card_type: String,
    collection: String,
    season: Option<String>,
    publisher: String,
    copies: i64,
    cover: Option<String>,
    wanted: bool,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct CardCursor {
    k: serde_json::Value,
    id: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CardPage {
    items: Vec<CardListItem>,
    next_cursor: Option<CardCursor>,
}

/// (expresión de orden, ascendente)
fn sort_spec(sort: &str) -> (&'static str, bool) {
    match sort {
        "numero" => ("natural_key(c.number)", true),
        "jugador" => ("lower(COALESCE(p.name, c.title, ''))", true),
        _ => ("c.created_at", false),
    }
}

fn json_to_sql(v: &serde_json::Value) -> Value {
    match v {
        serde_json::Value::Number(n) => n.as_i64().map(Value::Integer).unwrap_or(Value::Null),
        serde_json::Value::String(s) => Value::Text(s.clone()),
        _ => Value::Null,
    }
}

fn sql_to_json(v: Value) -> serde_json::Value {
    match v {
        Value::Integer(i) => serde_json::Value::from(i),
        Value::Text(s) => serde_json::Value::from(s),
        Value::Real(f) => serde_json::Value::from(f),
        _ => serde_json::Value::Null,
    }
}

#[tauri::command]
pub async fn cards_list(
    state: State<'_, AppState>,
    filters: CardFilters,
    sort: Option<String>,
    cursor: Option<CardCursor>,
    limit: Option<i64>,
) -> R<CardPage> {
    let conn = state.conn()?;
    let limit = limit.unwrap_or(60).clamp(1, 500);
    let (key, asc) = sort_spec(sort.as_deref().unwrap_or("recientes"));
    let (mut w, mut p) = build_where(&filters, None);
    if let Some(c) = &cursor {
        w.push(format!("({key}, c.id) {} (?, ?)", if asc { ">" } else { "<" }));
        p.push(json_to_sql(&c.k));
        p.push(Value::Integer(c.id));
    }
    let dir = if asc { "ASC" } else { "DESC" };
    let sql = format!(
        "SELECT c.id, c.number, COALESCE(p.name, c.title, 'Carta sin nombre'), p.id IS NOT NULL,
                c.card_type, co.name, co.season, pu.name, {ACTIVE}, {key},
                (SELECT sha256 FROM photos WHERE id = c.cover_photo_id),
                EXISTS (SELECT 1 FROM wantlist w WHERE w.card_id = c.id)
         {FROM} {} ORDER BY {key} {dir}, c.id {dir} LIMIT {}",
        where_sql(&w),
        limit + 1
    );
    let mut st = conn.prepare(&sql)?;
    let mut rows: Vec<(CardListItem, Value)> = st
        .query_map(params_from_iter(p.iter()), |r| {
            Ok((
                CardListItem {
                    id: r.get(0)?,
                    number: r.get(1)?,
                    name: r.get(2)?,
                    has_player: r.get(3)?,
                    card_type: r.get(4)?,
                    collection: r.get(5)?,
                    season: r.get(6)?,
                    publisher: r.get(7)?,
                    copies: r.get(8)?,
                    cover: r.get(10)?,
                    wanted: r.get(11)?,
                },
                r.get::<_, Value>(9)?,
            ))
        })?
        .collect::<Result<_, _>>()?;
    let next_cursor = if rows.len() as i64 > limit {
        rows.truncate(limit as usize);
        rows.last().map(|(item, k)| CardCursor { k: sql_to_json(k.clone()), id: item.id })
    } else {
        None
    };
    Ok(CardPage { items: rows.into_iter().map(|(i, _)| i).collect(), next_cursor })
}

#[tauri::command]
pub async fn cards_count(state: State<'_, AppState>, filters: CardFilters) -> R<i64> {
    let conn = state.conn()?;
    let (w, p) = build_where(&filters, None);
    let sql = format!("SELECT COUNT(*) {FROM} {}", where_sql(&w));
    Ok(conn.query_row(&sql, params_from_iter(p.iter()), |r| r.get(0))?)
}

// ======================= Facetas =======================

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Facet {
    key: String,
    label: String,
    n: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusCounts {
    todas: i64,
    tengo: i64,
    rep: i64,
    falta: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Facets {
    status: StatusCounts,
    /// De la más reciente a la más antigua («sin temporada», al final).
    seasons: Vec<Facet>,
    collections: Vec<Facet>,
    publishers: Vec<Facet>,
    types: Vec<Facet>,
    conditions: Vec<Facet>,
}

fn facet_query(conn: &Connection, f: &CardFilters, dim: Dim, select: &str, extra_join: &str, group: &str) -> R<Vec<Facet>> {
    let (w, p) = build_where(f, Some(dim));
    let sql = format!(
        "SELECT {select} {FROM} {extra_join} {} GROUP BY {group} ORDER BY 3 DESC, 2",
        where_sql(&w)
    );
    let rows = conn
        .prepare(&sql)?
        .query_map(params_from_iter(p.iter()), |r| {
            Ok(Facet { key: r.get::<_, Value>(0).map(|v| match v {
                Value::Integer(i) => i.to_string(),
                Value::Text(s) => s,
                _ => String::new(),
            })?, label: r.get(1)?, n: r.get(2)? })
        })?
        .collect::<Result<_, _>>()?;
    Ok(rows)
}

#[tauri::command]
pub async fn cards_facets(state: State<'_, AppState>, filters: CardFilters) -> R<Facets> {
    facets(&*state.conn()?, filters)
}

/// Al abrir una colección sin elegir temporada, las colecciones que se ofrecen son las de su misma temporada.
fn same_season(conn: &Connection, f: &CardFilters) -> R<CardFilters> {
    let mut f = f.clone();
    if f.seasons.is_empty() && !f.collection_ids.is_empty() {
        f.seasons = conn
            .prepare(&format!("SELECT DISTINCT COALESCE(season, '') FROM collections WHERE id IN ({})", placeholders(f.collection_ids.len())))?
            .query_map(params_from_iter(f.collection_ids.iter()), |r| r.get(0))?
            .collect::<Result<_, _>>()?;
    }
    Ok(f)
}

fn facets(conn: &Connection, filters: CardFilters) -> R<Facets> {

    let (w, p) = build_where(&filters, Some(Dim::Status));
    let sql = format!(
        "SELECT COUNT(*),
                COALESCE(SUM(n > 0), 0), COALESCE(SUM(n > 1), 0), COALESCE(SUM(n = 0), 0)
         FROM (SELECT {ACTIVE} AS n {FROM} {})",
        where_sql(&w)
    );
    let status = conn.query_row(&sql, params_from_iter(p.iter()), |r| {
        Ok(StatusCounts { todas: r.get(0)?, tengo: r.get(1)?, rep: r.get(2)?, falta: r.get(3)? })
    })?;

    let mut seasons = facet_query(
        conn,
        &filters,
        Dim::Season,
        "COALESCE(co.season, ''), COALESCE(co.season, 'Sin temporada'), COUNT(*)",
        "",
        "COALESCE(co.season, '')",
    )?;
    seasons.sort_by(|a, b| b.key.cmp(&a.key));
    let collections = facet_query(
        conn,
        &same_season(conn, &filters)?,
        Dim::Collection,
        // La temporada solo se añade si no forma ya parte del nombre.
        "co.id, co.name || CASE WHEN instr(co.name, co.season) = 0 THEN ' ' || co.season ELSE '' END, COUNT(*)",
        "",
        "co.id",
    )?;
    let publishers = facet_query(conn, &filters, Dim::Publisher, "pu.id, pu.name, COUNT(*)", "", "pu.id")?;
    let types = facet_query(conn, &filters, Dim::Type, "c.card_type, c.card_type, COUNT(*)", "", "c.card_type")?;
    let conditions = facet_query(
        conn,
        &filters,
        Dim::Condition,
        "cx.condition, cx.condition, COUNT(DISTINCT c.id)",
        "JOIN copies cx ON cx.card_id = c.id AND cx.disposed_at IS NULL",
        "cx.condition",
    )?;
    Ok(Facets { status, seasons, collections, publishers, types, conditions })
}

// ======================= Ficha =======================

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyRow {
    id: i64,
    condition: String,
    location: Option<String>,
    destination: String,
    asking_price_cents: Option<i64>,
    acquired_at: Option<String>,
    disposed_at: Option<String>,
    notes: Option<String>,
    created_at: String,
    photos: i64,
    /// Coste de entrada (reparto de la transacción de compra o cambio).
    cost_cents: Option<i64>,
    acquired_via: Option<String>,
    /// Importe de salida si se vendió o cambió.
    sold_cents: Option<i64>,
    disposed_via: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CardDetail {
    id: i64,
    number: String,
    title: Option<String>,
    card_type: String,
    notes: Option<String>,
    created_at: String,
    updated_at: String,
    collection_id: i64,
    collection: String,
    season: Option<String>,
    total_cards: Option<i64>,
    publisher_id: i64,
    publisher: String,
    player_id: Option<i64>,
    player: Option<String>,
    position: Option<String>,
    cover_photo_id: Option<i64>,
    /// Valoración vigente (por unidad).
    value_cents: Option<i64>,
    valuations: Vec<ValuationDto>,
    /// Valores personalizados de la carta y de sus ejemplares.
    custom: Vec<ValueDto>,
    wanted: Option<WantEntry>,
    photos: Vec<PhotoDto>,
    copies: Vec<CopyRow>,
    history: Vec<ActivityItem>,
}

#[tauri::command]
pub async fn card_get(state: State<'_, AppState>, id: i64) -> R<CardDetail> {
    let conn = state.conn()?;
    let card = conn
        .query_row(
            "SELECT c.id, c.number, c.title, c.card_type, c.notes, c.created_at, c.updated_at,
                    co.id, co.name, co.season, co.total_cards, pu.id, pu.name, p.id, p.name, p.position, c.cover_photo_id
             FROM cards c
             JOIN collections co ON co.id = c.collection_id
             JOIN publishers pu ON pu.id = co.publisher_id
             LEFT JOIN players p ON p.id = c.player_id
             WHERE c.id = ?1",
            [id],
            |r| {
                Ok(CardDetail {
                    id: r.get(0)?,
                    number: r.get(1)?,
                    title: r.get(2)?,
                    card_type: r.get(3)?,
                    notes: r.get(4)?,
                    created_at: r.get(5)?,
                    updated_at: r.get(6)?,
                    collection_id: r.get(7)?,
                    collection: r.get(8)?,
                    season: r.get(9)?,
                    total_cards: r.get(10)?,
                    publisher_id: r.get(11)?,
                    publisher: r.get(12)?,
                    player_id: r.get(13)?,
                    player: r.get(14)?,
                    position: r.get(15)?,
                    cover_photo_id: r.get(16)?,
                    value_cents: None,
                    valuations: Vec::new(),
                    custom: Vec::new(),
                    wanted: None,
                    photos: Vec::new(),
                    copies: Vec::new(),
                    history: Vec::new(),
                })
            },
        )
        .optional()?;
    let Some(mut card) = card else { return err("La carta no existe") };
    card.copies = conn
        .prepare(&format!(
            "SELECT id, condition, location, destination, asking_price_cents, acquired_at, disposed_at, notes, created_at,
                    (SELECT COUNT(*) FROM photo_links l WHERE l.copy_id = copies.id),
                    (SELECT ti.amount_cents FROM transaction_items ti WHERE ti.copy_id = copies.id AND ti.direction = 'in' ORDER BY ti.id DESC LIMIT 1),
                    (SELECT t.kind FROM transaction_items ti JOIN transactions t ON t.id = ti.transaction_id
                      WHERE ti.copy_id = copies.id AND ti.direction = 'in' ORDER BY ti.id DESC LIMIT 1),
                    (SELECT ti.amount_cents FROM transaction_items ti WHERE ti.copy_id = copies.id AND ti.direction = 'out' ORDER BY ti.id DESC LIMIT 1),
                    (SELECT t.kind FROM transaction_items ti JOIN transactions t ON t.id = ti.transaction_id
                      WHERE ti.copy_id = copies.id AND ti.direction = 'out' ORDER BY ti.id DESC LIMIT 1)
             FROM copies WHERE card_id = ?1 ORDER BY {COPY_ORDER}",
        ))?
        .query_map([id], |r| {
            Ok(CopyRow {
                id: r.get(0)?,
                condition: r.get(1)?,
                location: r.get(2)?,
                destination: r.get(3)?,
                asking_price_cents: r.get(4)?,
                acquired_at: r.get(5)?,
                disposed_at: r.get(6)?,
                notes: r.get(7)?,
                created_at: r.get(8)?,
                photos: r.get(9)?,
                cost_cents: r.get(10)?,
                acquired_via: r.get(11)?,
                sold_cents: r.get(12)?,
                disposed_via: r.get(13)?,
            })
        })?
        .collect::<Result<_, _>>()?;
    card.photos = list_photos(&conn, "card_id", id)?;
    card.wanted = want_entry(&conn, id)?;
    card.value_cents = conn
        .query_row(&format!("WITH {CUR_VAL} SELECT value_cents FROM cur_val WHERE card_id = ?1"), [id], |r| r.get(0))
        .optional()?;
    card.valuations = list_valuations(&conn, id)?;
    card.custom = values_for_card(&conn, id)?;
    card.history = read_history(&conn, Some(id), 30)?;
    Ok(card)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewCopy {
    condition: Option<String>,
    location: Option<String>,
    acquired_at: Option<String>,
    /// Si se indica, se registra una compra con este importe.
    cost_cents: Option<i64>,
    counterparty: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardInput {
    id: Option<i64>,
    collection_id: i64,
    /// Nombre del jugador: se reutiliza si ya existe (sin distinguir mayúsculas) o se crea.
    player_name: Option<String>,
    number: String,
    title: Option<String>,
    card_type: Option<String>,
    notes: Option<String>,
    /// Solo al crear: añade un primer ejemplar.
    first_copy: Option<NewCopy>,
}

pub(crate) fn resolve_player(conn: &Connection, name: Option<String>) -> R<Option<i64>> {
    let Some(name) = clean(name) else { return Ok(None) };
    let found: Option<i64> = conn
        .query_row("SELECT id FROM players WHERE name = ?1 COLLATE NOCASE ORDER BY id LIMIT 1", [&name], |r| r.get(0))
        .optional()?;
    match found {
        Some(id) => Ok(Some(id)),
        None => {
            conn.execute("INSERT INTO players (name) VALUES (?1)", [&name])?;
            Ok(Some(conn.last_insert_rowid()))
        }
    }
}

const CONDITIONS: [&str; 3] = ["Perfecta", "Buena", "Con defectos"];
const DESTINATIONS: [&str; 4] = ["coleccion", "venta", "cambio", "reservada"];

pub(crate) fn check_condition(c: &str) -> R<()> {
    if CONDITIONS.contains(&c) {
        Ok(())
    } else {
        err(format!("Estado no válido: {c}"))
    }
}

pub(crate) fn check_date(d: &Option<String>) -> R<()> {
    if let Some(d) = d {
        if chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d").is_err() {
            return err(format!("Fecha no válida: {d} (formato AAAA-MM-DD)"));
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn card_save(state: State<'_, AppState>, input: CardInput) -> R<i64> {
    let mut conn = state.conn()?;
    let number = required(&input.number, "Número")?;
    let card_type = clean(input.card_type).unwrap_or_else(|| "Base".into());
    let (title, notes) = (clean(input.title), clean(input.notes));
    if clean(input.player_name.clone()).is_none() && title.is_none() {
        return err("Indica un jugador o un título para la carta");
    }
    if let Some(fc) = &input.first_copy {
        check_condition(fc.condition.as_deref().unwrap_or("Perfecta"))?;
        check_date(&clean(fc.acquired_at.clone()))?;
        check_cost(fc.cost_cents)?;
    }
    let tx = conn.transaction()?;
    let player_id = resolve_player(&tx, input.player_name)?;
    let ts = now();
    let res = match input.id {
        Some(id) => tx
            .execute(
                "UPDATE cards SET collection_id = ?1, player_id = ?2, number = ?3, number_sort = ?4, title = ?5,
                   card_type = ?6, notes = ?7, updated_at = ?8 WHERE id = ?9",
                params![input.collection_id, player_id, number, db::number_sort(&number), title, card_type, notes, ts, id],
            )
            .map(|_| id),
        None => tx
            .execute(
                "INSERT INTO cards (collection_id, player_id, number, number_sort, title, card_type, notes, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
                params![input.collection_id, player_id, number, db::number_sort(&number), title, card_type, notes, ts],
            )
            .map(|_| tx.last_insert_rowid()),
    };
    let id = match res {
        Ok(id) => id,
        Err(e) if is_unique_violation(&e) => {
            return err(format!("Ya existe la carta Nº {number} ({card_type}) en esa colección"))
        }
        Err(e) if is_fk_violation(&e) => return err("La colección seleccionada no existe"),
        Err(e) => return Err(e.into()),
    };
    if input.id.is_some() {
        log_history(&tx, "card", Some(id), "updated", "Datos de la carta editados")?;
    } else {
        log_history(&tx, "card", Some(id), "created", &format!("Carta Nº {number} añadida al catálogo"))?;
        if let Some(fc) = input.first_copy {
            let acquired = clean(fc.acquired_at);
            let suffix = purchase_suffix(fc.cost_cents);
            let copy_id = insert_copy(&tx, id, fc.condition.unwrap_or_else(|| "Perfecta".into()), clean(fc.location), "coleccion".into(), None, acquired.clone(), None, &suffix)?;
            if let Some(cost) = fc.cost_cents {
                record_purchase(&tx, id, copy_id, cost, acquired.as_deref(), clean(fc.counterparty))?;
            }
        }
    }
    db::reindex_card(&tx, id)?;
    tx.commit()?;
    Ok(id)
}

#[tauri::command]
pub async fn card_delete(state: State<'_, AppState>, id: i64) -> R<()> {
    let files = {
        let mut conn = state.conn()?;
        let tx = conn.transaction()?;
        let photo_ids = photo_ids_for_card(&tx, id)?;
        tx.execute("DELETE FROM cards WHERE id = ?1", [id])?;
        tx.execute("DELETE FROM cards_fts WHERE rowid = ?1", [id])?;
        tx.execute("DELETE FROM history WHERE entity = 'card' AND entity_id = ?1", [id])?;
        let files = collect_orphans(&tx, &photo_ids)?;
        tx.commit()?;
        files
    };
    remove_orphan_files(&state.paths.data_dir, &files);
    Ok(())
}

// ======================= Ejemplares =======================

fn check_cost(c: Option<i64>) -> R<()> {
    if matches!(c, Some(v) if v < 0) {
        return err("El coste no puede ser negativo");
    }
    Ok(())
}

fn purchase_suffix(c: Option<i64>) -> String {
    c.map(|v| format!(" · compra {}", db::fmt_eur(v))).unwrap_or_default()
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn insert_copy(
    conn: &Connection,
    card_id: i64,
    condition: String,
    location: Option<String>,
    destination: String,
    asking: Option<i64>,
    acquired_at: Option<String>,
    notes: Option<String>,
    history_suffix: &str,
) -> R<i64> {
    conn.execute(
        "INSERT INTO copies (card_id, condition, location, destination, asking_price_cents, acquired_at, notes, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![card_id, condition, location, destination, asking, acquired_at, notes, now()],
    )?;
    let id = conn.last_insert_rowid();
    log_history(conn, "card", Some(card_id), "copy_added", &format!("Ejemplar añadido ({condition}){history_suffix}"))?;
    fulfil_if_wanted(conn, card_id)?;
    Ok(id)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyInput {
    id: Option<i64>,
    card_id: i64,
    condition: String,
    location: Option<String>,
    destination: Option<String>,
    asking_price_cents: Option<i64>,
    acquired_at: Option<String>,
    notes: Option<String>,
    /// Solo al crear: registra la compra del ejemplar.
    #[serde(default)]
    cost_cents: Option<i64>,
    #[serde(default)]
    counterparty: Option<String>,
}

#[tauri::command]
pub async fn copy_save(state: State<'_, AppState>, input: CopyInput) -> R<i64> {
    let mut conn = state.conn()?;
    check_condition(&input.condition)?;
    check_cost(input.cost_cents)?;
    let destination = clean(input.destination).unwrap_or_else(|| "coleccion".into());
    if !DESTINATIONS.contains(&destination.as_str()) {
        return err(format!("Destino no válido: {destination}"));
    }
    if matches!(input.asking_price_cents, Some(v) if v < 0) {
        return err("El precio no puede ser negativo");
    }
    let acquired_at = clean(input.acquired_at);
    check_date(&acquired_at)?;
    let (location, notes) = (clean(input.location), clean(input.notes));
    match input.id {
        Some(id) => {
            let n = conn.execute(
                "UPDATE copies SET condition = ?1, location = ?2, destination = ?3, asking_price_cents = ?4,
                   acquired_at = ?5, notes = ?6 WHERE id = ?7 AND card_id = ?8",
                params![input.condition, location, destination, input.asking_price_cents, acquired_at, notes, id, input.card_id],
            )?;
            if n == 0 {
                return err("El ejemplar no existe");
            }
            log_history(&conn, "card", Some(input.card_id), "copy_updated", "Ejemplar editado")?;
            Ok(id)
        }
        None => {
            if !db::exists(&conn, "SELECT 1 FROM cards WHERE id = ?1", input.card_id)? {
                return err("La carta no existe");
            }
            let tx = conn.transaction()?;
            let suffix = purchase_suffix(input.cost_cents);
            let id = insert_copy(&tx, input.card_id, input.condition, location, destination, input.asking_price_cents, acquired_at.clone(), notes, &suffix)?;
            if let Some(cost) = input.cost_cents {
                record_purchase(&tx, input.card_id, id, cost, acquired_at.as_deref(), clean(input.counterparty))?;
            }
            tx.commit()?;
            Ok(id)
        }
    }
}

/// Marca un ejemplar como ya no poseído (vendido, cambiado, perdido…). Se conserva para el historial.
#[tauri::command]
pub async fn copy_dispose(state: State<'_, AppState>, id: i64, reason: Option<String>) -> R<()> {
    let conn = state.conn()?;
    let card_id: Option<i64> = conn
        .query_row("SELECT card_id FROM copies WHERE id = ?1 AND disposed_at IS NULL", [id], |r| r.get(0))
        .optional()?;
    let Some(card_id) = card_id else { return err("El ejemplar no existe o ya se dio de baja") };
    conn.execute("UPDATE copies SET disposed_at = ?1 WHERE id = ?2", params![now(), id])?;
    let reason = clean(reason).map(|r| format!(" · {r}")).unwrap_or_default();
    log_history(&conn, "card", Some(card_id), "copy_disposed", &format!("Ejemplar dado de baja{reason}"))?;
    Ok(())
}

/// Borra un ejemplar creado por error.
#[tauri::command]
pub async fn copy_delete(state: State<'_, AppState>, id: i64) -> R<()> {
    let files = {
        let mut conn = state.conn()?;
        let tx = conn.transaction()?;
        let card_id: Option<i64> =
            tx.query_row("SELECT card_id FROM copies WHERE id = ?1", [id], |r| r.get(0)).optional()?;
        let Some(card_id) = card_id else { return err("El ejemplar no existe") };
        let photo_ids = photo_ids_for_copy(&tx, id)?;
        tx.execute("DELETE FROM copies WHERE id = ?1", [id])?;
        log_history(&tx, "card", Some(card_id), "copy_deleted", "Ejemplar eliminado")?;
        let files = collect_orphans(&tx, &photo_ids)?;
        tx.commit()?;
        files
    };
    remove_orphan_files(&state.paths.data_dir, &files);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn numbers(conn: &Connection, f: &CardFilters) -> Vec<String> {
        let (w, p) = build_where(f, None);
        conn.prepare(&format!("SELECT c.number {FROM} {} ORDER BY c.number", where_sql(&w)))
            .unwrap()
            .query_map(params_from_iter(p.iter()), |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    }

    #[test]
    fn filtro_por_temporada() {
        let mut conn = Connection::open_in_memory().unwrap();
        db::migrate(&mut conn).unwrap();
        conn.execute_batch(
            "INSERT INTO publishers (id, name) VALUES (1, 'Panini');
             INSERT INTO collections (id, publisher_id, name, season, created_at) VALUES
               (1, 1, 'A', '2024-2025', ''), (2, 1, 'B', '2025-2026', ''), (3, 1, 'C', NULL, '');
             INSERT INTO cards (collection_id, number, created_at, updated_at) VALUES
               (1, '1', '', ''), (2, '2', '', ''), (3, '3', '', '');",
        )
        .unwrap();
        let by = |s: &[&str]| CardFilters { seasons: s.iter().map(|v| v.to_string()).collect(), ..Default::default() };

        assert_eq!(numbers(&conn, &by(&[])), ["1", "2", "3"]);
        assert_eq!(numbers(&conn, &by(&["2025-2026"])), ["2"]);
        assert_eq!(numbers(&conn, &by(&["2024-2025", ""])), ["1", "3"]);

        // La faceta de colecciones se limita a la temporada elegida; la de temporadas no.
        let f = by(&["2024-2025"]);
        let n = |dim, group: &str| facet_query(&conn, &f, dim, "co.id, co.name, COUNT(*)", "", group).unwrap().len();
        assert_eq!(n(Dim::Collection, "co.id"), 1);
        assert_eq!(n(Dim::Season, "COALESCE(co.season, '')"), 3);
    }

    #[test]
    fn colecciones_de_la_misma_temporada() {
        let mut conn = Connection::open_in_memory().unwrap();
        db::migrate(&mut conn).unwrap();
        conn.execute_batch(
            "INSERT INTO publishers (id, name) VALUES (1, 'Panini');
             INSERT INTO collections (id, publisher_id, name, season, created_at) VALUES
               (1, 1, 'Liga 2024-2025', '2024-2025', ''), (2, 1, 'Copa', '2024-2025', ''), (3, 1, 'Liga', '2025-2026', ''), (4, 1, 'Suelta', NULL, '');
             INSERT INTO cards (collection_id, number, created_at, updated_at) VALUES (1, '1', '', ''), (2, '1', '', ''), (3, '1', '', ''), (4, '1', '', '');",
        )
        .unwrap();
        let labels = |ids: &[i64]| {
            let f = CardFilters { collection_ids: ids.to_vec(), ..Default::default() };
            let mut l: Vec<_> = facets(&conn, f).unwrap().collections.into_iter().map(|c| c.label).collect();
            l.sort();
            l
        };
        assert_eq!(labels(&[1]), ["Copa 2024-2025", "Liga 2024-2025"]);
        assert_eq!(labels(&[4]), ["Suelta"]);
        assert_eq!(labels(&[]).len(), 4);
    }

    #[test]
    fn orden_natural_por_numero() {
        let mut xs = ["LE10", "10", "45-A", "LE2", "2", "45", "LE-AG", "71bis", "le5"];
        xs.sort_by_key(|n| db::natural_key(n));
        assert_eq!(xs, ["2", "10", "45", "45-A", "71bis", "LE-AG", "LE2", "le5", "LE10"]);
    }
}
