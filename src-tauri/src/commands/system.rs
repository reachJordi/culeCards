//! Información de la app, contadores de la barra lateral y Dashboard.

use crate::db::{self, R};
use crate::AppState;
use rusqlite::Connection;
use serde::Serialize;
use tauri::State;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    version: String,
    schema_version: i64,
    expected_schema_version: i64,
    data_dir: String,
    portable: bool,
    db_bytes: u64,
}

#[tauri::command]
pub async fn app_info(app: tauri::AppHandle, state: State<'_, AppState>) -> R<AppInfo> {
    let conn = state.conn()?;
    let db_bytes = std::fs::metadata(state.paths.data_dir.join(db::DB_FILE)).map(|m| m.len()).unwrap_or(0);
    Ok(AppInfo {
        version: app.package_info().version.to_string(),
        schema_version: db::schema_version(&conn),
        expected_schema_version: db::expected_schema_version(),
        data_dir: state.paths.data_dir.display().to_string(),
        portable: state.paths.portable,
        db_bytes,
    })
}

fn count(conn: &Connection, sql: &str) -> R<i64> {
    Ok(conn.query_row(sql, [], |r| r.get(0))?)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SidebarCounts {
    cards: i64,
    collections: i64,
    duplicates: i64,
    wantlist: i64,
    players: i64,
    publishers: i64,
}

#[tauri::command]
pub async fn sidebar_counts(state: State<'_, AppState>) -> R<SidebarCounts> {
    let conn = state.conn()?;
    Ok(SidebarCounts {
        cards: count(&conn, "SELECT COUNT(*) FROM cards")?,
        collections: count(&conn, "SELECT COUNT(*) FROM collections")?,
        duplicates: count(
            &conn,
            "SELECT COUNT(*) FROM (SELECT card_id FROM copies WHERE disposed_at IS NULL GROUP BY card_id HAVING COUNT(*) > 1)",
        )?,
        wantlist: count(&conn, "SELECT COUNT(*) FROM wantlist")?,
        players: count(&conn, "SELECT COUNT(*) FROM players")?,
        publishers: count(&conn, "SELECT COUNT(*) FROM publishers")?,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardSummary {
    catalog_cards: i64,
    owned_cards: i64,
    copies: i64,
    duplicate_copies: i64,
    cards_this_month: i64,
    collections: i64,
    collections_done: i64,
}

#[tauri::command]
pub async fn dashboard_summary(state: State<'_, AppState>) -> R<DashboardSummary> {
    let conn = state.conn()?;
    let month_start = chrono::Utc::now().format("%Y-%m-01T00:00:00Z").to_string();
    let cards_this_month: i64 =
        conn.query_row("SELECT COUNT(*) FROM cards WHERE created_at >= ?1", [&month_start], |r| r.get(0))?;
    let copies = count(&conn, "SELECT COUNT(*) FROM copies WHERE disposed_at IS NULL")?;
    let owned = count(&conn, "SELECT COUNT(DISTINCT card_id) FROM copies WHERE disposed_at IS NULL")?;
    Ok(DashboardSummary {
        catalog_cards: count(&conn, "SELECT COUNT(*) FROM cards")?,
        owned_cards: owned,
        copies,
        duplicate_copies: copies - owned,
        cards_this_month,
        collections: count(&conn, "SELECT COUNT(*) FROM collections")?,
        collections_done: count(
            &conn,
            "SELECT COUNT(*) FROM collections co WHERE
               (SELECT COUNT(DISTINCT cp.card_id) FROM copies cp JOIN cards c ON c.id = cp.card_id
                 WHERE c.collection_id = co.id AND cp.disposed_at IS NULL)
               >= MAX(COALESCE(co.total_cards, 0), (SELECT COUNT(*) FROM cards c WHERE c.collection_id = co.id))
               AND MAX(COALESCE(co.total_cards, 0), (SELECT COUNT(*) FROM cards c WHERE c.collection_id = co.id)) > 0",
        )?,
    })
}

/// Carta del catálogo sin ningún ejemplar activo (informe para imprimir).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MissingCard {
    collection_id: i64,
    number: String,
    name: String,
    card_type: String,
}

fn missing_cards(conn: &Connection) -> R<Vec<MissingCard>> {
    let rows = conn
        .prepare(
            "SELECT c.collection_id, c.number, COALESCE(p.name, c.title, 'Carta sin nombre'), c.card_type
             FROM cards c LEFT JOIN players p ON p.id = c.player_id
             WHERE NOT EXISTS (SELECT 1 FROM copies cp WHERE cp.card_id = c.id AND cp.disposed_at IS NULL)
             ORDER BY c.collection_id, COALESCE(c.number_sort, 1000000000), c.number, c.id",
        )?
        .query_map([], |r| Ok(MissingCard { collection_id: r.get(0)?, number: r.get(1)?, name: r.get(2)?, card_type: r.get(3)? }))?
        .collect::<Result<_, _>>()?;
    Ok(rows)
}

#[tauri::command]
pub async fn report_missing_cards(state: State<'_, AppState>) -> R<Vec<MissingCard>> {
    let conn = state.conn()?;
    missing_cards(&conn)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentCard {
    id: i64,
    number: String,
    name: String,
    card_type: String,
    collection: String,
    publisher: String,
    copies: i64,
    cover: Option<String>,
}

#[tauri::command]
pub async fn recent_cards(state: State<'_, AppState>, limit: Option<i64>) -> R<Vec<RecentCard>> {
    let conn = state.conn()?;
    let mut st = conn.prepare(
        "SELECT c.id, c.number, COALESCE(p.name, c.title, 'Carta sin nombre'), c.card_type, co.name, pu.name,
                (SELECT COUNT(*) FROM copies cp WHERE cp.card_id = c.id AND cp.disposed_at IS NULL),
                (SELECT sha256 FROM photos WHERE id = c.cover_photo_id)
         FROM cards c
         JOIN collections co ON co.id = c.collection_id
         JOIN publishers pu ON pu.id = co.publisher_id
         LEFT JOIN players p ON p.id = c.player_id
         ORDER BY c.created_at DESC, c.id DESC LIMIT ?1",
    )?;
    let rows = st
        .query_map([limit.unwrap_or(6).clamp(1, 50)], |r| {
            Ok(RecentCard {
                id: r.get(0)?,
                number: r.get(1)?,
                name: r.get(2)?,
                card_type: r.get(3)?,
                collection: r.get(4)?,
                publisher: r.get(5)?,
                copies: r.get(6)?,
                cover: r.get(7)?,
            })
        })?
        .collect::<Result<_, _>>()?;
    Ok(rows)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityItem {
    id: i64,
    entity: String,
    entity_id: Option<i64>,
    action: String,
    text: String,
    amount_cents: Option<i64>,
    at: String,
}

#[tauri::command]
pub async fn recent_activity(state: State<'_, AppState>, limit: Option<i64>) -> R<Vec<ActivityItem>> {
    let conn = state.conn()?;
    read_history(&conn, None, limit.unwrap_or(6))
}

pub fn read_history(conn: &Connection, card_id: Option<i64>, limit: i64) -> R<Vec<ActivityItem>> {
    let mut st = conn.prepare(
        "SELECT id, entity, entity_id, action, detail_json, at FROM history
         WHERE ?1 IS NULL OR (entity = 'card' AND entity_id = ?1)
         ORDER BY at DESC, id DESC LIMIT ?2",
    )?;
    let rows = st
        .query_map(rusqlite::params![card_id, limit.clamp(1, 200)], |r| {
            let detail: Option<String> = r.get(4)?;
            let v = detail.and_then(|d| serde_json::from_str::<serde_json::Value>(&d).ok());
            let text = v.as_ref().and_then(|v| v.get("text").and_then(|t| t.as_str()).map(str::to_string)).unwrap_or_default();
            let amount_cents = v.as_ref().and_then(|v| v.get("amount").and_then(|a| a.as_i64()));
            Ok(ActivityItem {
                id: r.get(0)?,
                entity: r.get(1)?,
                entity_id: r.get(2)?,
                action: r.get(3)?,
                text,
                amount_cents,
                at: r.get(5)?,
            })
        })?
        .collect::<Result<_, _>>()?;
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn faltan_las_cartas_sin_ejemplar_activo() {
        let mut conn = Connection::open_in_memory().unwrap();
        db::migrate(&mut conn).unwrap();
        conn.execute_batch(
            "INSERT INTO publishers (id, name) VALUES (1, 'Panini');
             INSERT INTO collections (id, publisher_id, name, created_at) VALUES (1, 1, 'A', '');
             INSERT INTO cards (id, collection_id, number, number_sort, title, created_at, updated_at) VALUES
               (1, 1, '10', 10, 'Vendida', '', ''), (2, 1, '2', 2, 'Nunca', '', ''), (3, 1, '3', 3, 'La tengo', '', '');
             INSERT INTO copies (card_id, disposed_at, created_at) VALUES (1, '2026-01-01', ''), (3, NULL, ''), (3, '2026-01-01', '');",
        )
        .unwrap();
        let got: Vec<String> = missing_cards(&conn).unwrap().into_iter().map(|m| m.name).collect();
        assert_eq!(got, ["Nunca", "Vendida"]);
    }
}
