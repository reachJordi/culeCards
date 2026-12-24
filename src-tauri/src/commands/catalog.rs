//! Editoriales, colecciones y jugadores.

use crate::db::{self, clean, err, is_fk_violation, is_unique_violation, log_history, now, required, R};
use crate::AppState;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::State;

// ======================= Editoriales =======================

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublisherRow {
    id: i64,
    name: String,
    country: Option<String>,
    notes: Option<String>,
    collections: i64,
    cards: i64,
    owned: i64,
    target: i64,
}

#[tauri::command]
pub async fn publishers_list(state: State<'_, AppState>) -> R<Vec<PublisherRow>> {
    let conn = state.conn()?;
    let mut st = conn.prepare(
        "SELECT pu.id, pu.name, pu.country, pu.notes,
           (SELECT COUNT(*) FROM collections co WHERE co.publisher_id = pu.id),
           (SELECT COUNT(*) FROM cards c JOIN collections co ON co.id = c.collection_id WHERE co.publisher_id = pu.id),
           (SELECT COUNT(DISTINCT cp.card_id) FROM copies cp JOIN cards c ON c.id = cp.card_id
              JOIN collections co ON co.id = c.collection_id
              WHERE co.publisher_id = pu.id AND cp.disposed_at IS NULL),
           (SELECT COALESCE(SUM(COALESCE(co.total_cards, (SELECT COUNT(*) FROM cards c WHERE c.collection_id = co.id))), 0)
              FROM collections co WHERE co.publisher_id = pu.id)
         FROM publishers pu ORDER BY pu.name COLLATE NOCASE",
    )?;
    let rows = st
        .query_map([], |r| {
            Ok(PublisherRow {
                id: r.get(0)?,
                name: r.get(1)?,
                country: r.get(2)?,
                notes: r.get(3)?,
                collections: r.get(4)?,
                cards: r.get(5)?,
                owned: r.get(6)?,
                target: r.get(7)?,
            })
        })?
        .collect::<Result<_, _>>()?;
    Ok(rows)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublisherInput {
    id: Option<i64>,
    name: String,
    country: Option<String>,
    notes: Option<String>,
}

#[tauri::command]
pub async fn publisher_save(state: State<'_, AppState>, input: PublisherInput) -> R<i64> {
    let conn = state.conn()?;
    let name = required(&input.name, "Nombre")?;
    let (country, notes) = (clean(input.country), clean(input.notes));
    let res = match input.id {
        Some(id) => conn
            .execute(
                "UPDATE publishers SET name = ?1, country = ?2, notes = ?3 WHERE id = ?4",
                params![name, country, notes, id],
            )
            .map(|_| id),
        None => conn
            .execute("INSERT INTO publishers (name, country, notes) VALUES (?1, ?2, ?3)", params![name, country, notes])
            .map(|_| conn.last_insert_rowid()),
    };
    match res {
        Ok(id) => {
            if input.id.is_some() {
                db::reindex_where(&conn, "co.publisher_id = ?1", id)?;
            }
            Ok(id)
        }
        Err(e) if is_unique_violation(&e) => err(format!("Ya existe una editorial llamada «{name}»")),
        Err(e) => Err(e.into()),
    }
}

#[tauri::command]
pub async fn publisher_delete(state: State<'_, AppState>, id: i64) -> R<()> {
    let conn = state.conn()?;
    match conn.execute("DELETE FROM publishers WHERE id = ?1", [id]) {
        Ok(_) => Ok(()),
        Err(e) if is_fk_violation(&e) => err("No se puede eliminar: la editorial tiene colecciones"),
        Err(e) => Err(e.into()),
    }
}

// ======================= Colecciones =======================

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionRow {
    id: i64,
    publisher_id: i64,
    publisher: String,
    name: String,
    season: Option<String>,
    total_cards: Option<i64>,
    notes: Option<String>,
    catalog_cards: i64,
    owned: i64,
    duplicates: i64,
    /// SHA-256 de la portada (miniatura en thumbs/).
    cover: Option<String>,
    series_id: Option<i64>,
    series: Option<String>,
}

#[tauri::command]
pub async fn collections_list(state: State<'_, AppState>, season: Option<String>) -> R<Vec<CollectionRow>> {
    let conn = state.conn()?;
    let season = clean(season);
    let mut st = conn.prepare(
        "SELECT co.id, co.publisher_id, pu.name, co.name, co.season, co.total_cards, co.notes,
           (SELECT COUNT(*) FROM cards c WHERE c.collection_id = co.id),
           (SELECT COUNT(DISTINCT cp.card_id) FROM copies cp JOIN cards c ON c.id = cp.card_id
              WHERE c.collection_id = co.id AND cp.disposed_at IS NULL),
           (SELECT COUNT(*) - COUNT(DISTINCT cp.card_id) FROM copies cp JOIN cards c ON c.id = cp.card_id
              WHERE c.collection_id = co.id AND cp.disposed_at IS NULL),
           (SELECT sha256 FROM photos WHERE id = co.cover_photo_id),
           co.series_id, (SELECT name FROM series WHERE id = co.series_id)
         FROM collections co JOIN publishers pu ON pu.id = co.publisher_id
         WHERE ?1 IS NULL OR co.season = ?1
         ORDER BY co.season DESC, co.name COLLATE NOCASE",
    )?;
    let rows = st
        .query_map([season], |r| {
            Ok(CollectionRow {
                id: r.get(0)?,
                publisher_id: r.get(1)?,
                publisher: r.get(2)?,
                name: r.get(3)?,
                season: r.get(4)?,
                total_cards: r.get(5)?,
                notes: r.get(6)?,
                catalog_cards: r.get(7)?,
                owned: r.get(8)?,
                duplicates: r.get(9)?,
                cover: r.get(10)?,
                series_id: r.get(11)?,
                series: r.get(12)?,
            })
        })?
        .collect::<Result<_, _>>()?;
    Ok(rows)
}

#[tauri::command]
pub async fn collection_seasons(state: State<'_, AppState>) -> R<Vec<String>> {
    let conn = state.conn()?;
    let rows = conn
        .prepare("SELECT DISTINCT season FROM collections WHERE season IS NOT NULL ORDER BY season DESC")?
        .query_map([], |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    Ok(rows)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionInput {
    id: Option<i64>,
    publisher_id: i64,
    name: String,
    season: Option<String>,
    total_cards: Option<i64>,
    notes: Option<String>,
    #[serde(default)]
    series_id: Option<i64>,
}

#[tauri::command]
pub async fn collection_save(state: State<'_, AppState>, input: CollectionInput) -> R<i64> {
    let conn = state.conn()?;
    let name = required(&input.name, "Nombre")?;
    let (season, notes) = (clean(input.season), clean(input.notes));
    if let Some(t) = input.total_cards {
        if t < 0 {
            return err("El tamaño de la colección no puede ser negativo");
        }
    }
    if let Some(sid) = input.series_id {
        if !db::exists(&conn, "SELECT 1 FROM series WHERE id = ?1", sid)? {
            return err("La serie seleccionada no existe");
        }
    }
    let res = match input.id {
        Some(id) => conn
            .execute(
                "UPDATE collections SET publisher_id = ?1, name = ?2, season = ?3, total_cards = ?4, notes = ?5, series_id = ?6 WHERE id = ?7",
                params![input.publisher_id, name, season, input.total_cards, notes, input.series_id, id],
            )
            .map(|_| id),
        None => conn
            .execute(
                "INSERT INTO collections (publisher_id, name, season, total_cards, notes, series_id, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![input.publisher_id, name, season, input.total_cards, notes, input.series_id, now()],
            )
            .map(|_| conn.last_insert_rowid()),
    };
    match res {
        Ok(id) => {
            if input.id.is_some() {
                db::reindex_where(&conn, "c.collection_id = ?1", id)?;
            } else {
                log_history(&conn, "collection", Some(id), "created", &format!("Colección «{name}» creada"))?;
            }
            Ok(id)
        }
        Err(e) if is_unique_violation(&e) => err("Ya existe una colección con ese nombre y temporada en la editorial"),
        Err(e) if is_fk_violation(&e) => err("La editorial seleccionada no existe"),
        Err(e) => Err(e.into()),
    }
}

#[tauri::command]
pub async fn collection_delete(state: State<'_, AppState>, id: i64) -> R<()> {
    let files = {
        let mut conn = state.conn()?;
        let tx = conn.transaction()?;
        let cover: Option<i64> = tx
            .query_row("SELECT cover_photo_id FROM collections WHERE id = ?1", [id], |r| r.get(0))
            .optional()?
            .flatten();
        match tx.execute("DELETE FROM collections WHERE id = ?1", [id]) {
            Ok(_) => {}
            Err(e) if is_fk_violation(&e) => return err("No se puede eliminar: la colección tiene cartas"),
            Err(e) => return Err(e.into()),
        }
        let files = match cover {
            Some(c) => super::photos::collect_orphans(&tx, &[c])?,
            None => vec![],
        };
        tx.commit()?;
        files
    };
    super::photos::remove_orphan_files(&state.paths.data_dir, &files);
    Ok(())
}

#[tauri::command]
pub async fn card_types(state: State<'_, AppState>) -> R<Vec<String>> {
    let conn = state.conn()?;
    let mut types: Vec<String> = conn
        .prepare("SELECT card_type FROM cards GROUP BY card_type ORDER BY COUNT(*) DESC")?
        .query_map([], |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    for t in ["Base", "Especial", "Rookie", "Firmada", "Refractor", "Súper Crack", "Diamante"] {
        if !types.iter().any(|x| x == t) {
            types.push(t.to_string());
        }
    }
    Ok(types)
}

// ======================= Series =======================

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesRow {
    id: i64,
    name: String,
    collections: i64,
}

#[tauri::command]
pub async fn series_list(state: State<'_, AppState>) -> R<Vec<SeriesRow>> {
    let conn = state.conn()?;
    let rows = conn
        .prepare(
            "SELECT s.id, s.name, (SELECT COUNT(*) FROM collections co WHERE co.series_id = s.id)
             FROM series s ORDER BY s.name COLLATE NOCASE",
        )?
        .query_map([], |r| Ok(SeriesRow { id: r.get(0)?, name: r.get(1)?, collections: r.get(2)? }))?
        .collect::<Result<_, _>>()?;
    Ok(rows)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesInput {
    id: Option<i64>,
    name: String,
}

#[tauri::command]
pub async fn series_save(state: State<'_, AppState>, input: SeriesInput) -> R<i64> {
    let name = required(&input.name, "Nombre de la serie")?;
    if name.chars().count() > 80 {
        return err("El nombre de la serie es demasiado largo");
    }
    let mut conn = state.conn()?;
    let tx = conn.transaction()?;
    let res = match input.id {
        Some(id) => tx.execute("UPDATE series SET name = ?1 WHERE id = ?2", params![name, id]).map(|n| (id, n)),
        None => tx
            .execute("INSERT INTO series (name, created_at) VALUES (?1, ?2)", params![name, now()])
            .map(|n| (tx.last_insert_rowid(), n)),
    };
    let id = match res {
        Ok((_, 0)) => return err("La serie no existe"),
        Ok((id, _)) => id,
        Err(e) if is_unique_violation(&e) => return err(format!("Ya existe la serie «{name}»")),
        Err(e) => return Err(e.into()),
    };
    if input.id.is_some() {
        // El nombre de la serie forma parte de la búsqueda de las cartas.
        db::reindex_where(&tx, "co.series_id = ?1", id)?;
    }
    tx.commit()?;
    Ok(id)
}

/// Borra la serie; sus colecciones quedan «sin serie» (no se borra ninguna colección).
#[tauri::command]
pub async fn series_delete(state: State<'_, AppState>, id: i64) -> R<i64> {
    let mut conn = state.conn()?;
    let tx = conn.transaction()?;
    let n: i64 = tx.query_row("SELECT COUNT(*) FROM collections WHERE series_id = ?1", [id], |r| r.get(0))?;
    let cards: Vec<i64> = tx
        .prepare("SELECT c.id FROM cards c JOIN collections co ON co.id = c.collection_id WHERE co.series_id = ?1")?
        .query_map([id], |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    if tx.execute("DELETE FROM series WHERE id = ?1", [id])? == 0 {
        return err("La serie no existe");
    }
    for c in cards {
        db::reindex_card(&tx, c)?;
    }
    tx.commit()?;
    Ok(n)
}

// ======================= Jugadores =======================

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerRow {
    id: i64,
    name: String,
    position: Option<String>,
    first_year: Option<i64>,
    last_year: Option<i64>,
    notes: Option<String>,
    cards: i64,
    owned: i64,
}

#[derive(Serialize, Deserialize)]
pub struct PlayerCursor {
    k: String,
    id: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerPage {
    items: Vec<PlayerRow>,
    next_cursor: Option<PlayerCursor>,
}

const PLAYER_COLS: &str = "p.id, p.name, p.position, p.first_year, p.last_year, p.notes,
   (SELECT COUNT(*) FROM cards c WHERE c.player_id = p.id),
   (SELECT COUNT(DISTINCT cp.card_id) FROM copies cp JOIN cards c ON c.id = cp.card_id
      WHERE c.player_id = p.id AND cp.disposed_at IS NULL),
   lower(p.name)";

fn like_pattern(q: &Option<String>) -> Option<String> {
    q.as_ref().map(|s| format!("%{}%", s.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")))
}

#[tauri::command]
pub async fn players_list(
    state: State<'_, AppState>,
    query: Option<String>,
    cursor: Option<PlayerCursor>,
    limit: Option<i64>,
) -> R<PlayerPage> {
    let conn = state.conn()?;
    let limit = limit.unwrap_or(25).clamp(1, 200);
    let pat = like_pattern(&clean(query));
    let (ck, cid) = match &cursor {
        Some(c) => (Some(c.k.clone()), Some(c.id)),
        None => (None, None),
    };
    let sql = format!(
        "SELECT {PLAYER_COLS} FROM players p
         WHERE (?1 IS NULL OR p.name LIKE ?1 ESCAPE '\\')
           AND (?2 IS NULL OR (lower(p.name), p.id) > (?2, ?3))
         ORDER BY lower(p.name), p.id LIMIT ?4"
    );
    let mut st = conn.prepare(&sql)?;
    let mut keys = Vec::new();
    let items: Vec<PlayerRow> = st
        .query_map(params![pat, ck, cid, limit + 1], |r| {
            Ok((
                PlayerRow {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    position: r.get(2)?,
                    first_year: r.get(3)?,
                    last_year: r.get(4)?,
                    notes: r.get(5)?,
                    cards: r.get(6)?,
                    owned: r.get(7)?,
                },
                r.get::<_, String>(8)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?
        .into_iter()
        .map(|(p, k)| {
            keys.push(k);
            p
        })
        .collect();
    let mut items = items;
    let next_cursor = if items.len() as i64 > limit {
        items.truncate(limit as usize);
        let last = items.last().unwrap();
        Some(PlayerCursor { k: keys[limit as usize - 1].clone(), id: last.id })
    } else {
        None
    };
    Ok(PlayerPage { items, next_cursor })
}

#[tauri::command]
pub async fn players_count(state: State<'_, AppState>, query: Option<String>) -> R<i64> {
    let conn = state.conn()?;
    let pat = like_pattern(&clean(query));
    Ok(conn.query_row(
        "SELECT COUNT(*) FROM players p WHERE ?1 IS NULL OR p.name LIKE ?1 ESCAPE '\\'",
        [pat],
        |r| r.get(0),
    )?)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerCard {
    id: i64,
    number: String,
    card_type: String,
    collection: String,
    season: Option<String>,
    copies: i64,
    cover: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerDetail {
    player: PlayerRow,
    cards: Vec<PlayerCard>,
}

#[tauri::command]
pub async fn player_get(state: State<'_, AppState>, id: i64) -> R<PlayerDetail> {
    let conn = state.conn()?;
    let sql = format!("SELECT {PLAYER_COLS} FROM players p WHERE p.id = ?1");
    let player = conn
        .query_row(&sql, [id], |r| {
            Ok(PlayerRow {
                id: r.get(0)?,
                name: r.get(1)?,
                position: r.get(2)?,
                first_year: r.get(3)?,
                last_year: r.get(4)?,
                notes: r.get(5)?,
                cards: r.get(6)?,
                owned: r.get(7)?,
            })
        })
        .optional()?;
    let Some(player) = player else { return err("El jugador no existe") };
    let cards = conn
        .prepare(
            "SELECT c.id, c.number, c.card_type, co.name, co.season,
               (SELECT COUNT(*) FROM copies cp WHERE cp.card_id = c.id AND cp.disposed_at IS NULL),
               (SELECT sha256 FROM photos WHERE id = c.cover_photo_id)
             FROM cards c JOIN collections co ON co.id = c.collection_id
             WHERE c.player_id = ?1
             ORDER BY co.season DESC, co.name, c.number_sort, c.number LIMIT 200",
        )?
        .query_map([id], |r| {
            Ok(PlayerCard {
                id: r.get(0)?,
                number: r.get(1)?,
                card_type: r.get(2)?,
                collection: r.get(3)?,
                season: r.get(4)?,
                copies: r.get(5)?,
                cover: r.get(6)?,
            })
        })?
        .collect::<Result<_, _>>()?;
    Ok(PlayerDetail { player, cards })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerInput {
    id: Option<i64>,
    name: String,
    position: Option<String>,
    first_year: Option<i64>,
    last_year: Option<i64>,
    notes: Option<String>,
}

#[tauri::command]
pub async fn player_save(state: State<'_, AppState>, input: PlayerInput) -> R<i64> {
    let conn = state.conn()?;
    let name = required(&input.name, "Nombre")?;
    let (position, notes) = (clean(input.position), clean(input.notes));
    if let (Some(a), Some(b)) = (input.first_year, input.last_year) {
        if b < a {
            return err("El último año no puede ser anterior al primero");
        }
    }
    let id = match input.id {
        Some(id) => {
            conn.execute(
                "UPDATE players SET name = ?1, position = ?2, first_year = ?3, last_year = ?4, notes = ?5 WHERE id = ?6",
                params![name, position, input.first_year, input.last_year, notes, id],
            )?;
            db::reindex_where(&conn, "c.player_id = ?1", id)?;
            id
        }
        None => {
            conn.execute(
                "INSERT INTO players (name, position, first_year, last_year, notes) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![name, position, input.first_year, input.last_year, notes],
            )?;
            conn.last_insert_rowid()
        }
    };
    Ok(id)
}

#[tauri::command]
pub async fn player_delete(state: State<'_, AppState>, id: i64) -> R<()> {
    let mut conn = state.conn()?;
    let tx = conn.transaction()?;
    let ids: Vec<i64> = tx
        .prepare("SELECT id FROM cards WHERE player_id = ?1")?
        .query_map([id], |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    tx.execute("DELETE FROM players WHERE id = ?1", [id])?;
    for cid in ids {
        db::reindex_card(&tx, cid)?;
    }
    tx.commit()?;
    Ok(())
}
