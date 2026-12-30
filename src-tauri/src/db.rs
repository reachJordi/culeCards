//! Conexión SQLite, migraciones y utilidades compartidas.

use rusqlite::functions::FunctionFlags;
use rusqlite::{params, Connection, OptionalExtension};
use rusqlite_migration::{Migrations, M};
use serde::Serialize;
use std::path::Path;

pub const DB_FILE: &str = "culecards.db";

fn migrations() -> Migrations<'static> {
    Migrations::new(vec![
        M::up(include_str!("../migrations/0001_init.sql")),
        M::up(include_str!("../migrations/0002_tx_items_index.sql")),
        M::up(include_str!("../migrations/0003_custom_values_cleanup.sql")),
        M::up(include_str!("../migrations/0004_collection_cover.sql")),
        M::up(include_str!("../migrations/0005_series.sql")),
    ])
}

/// Versión de esquema que espera este binario.
pub fn expected_schema_version() -> i64 {
    5
}

/// Abre (o crea) la base en `path` con la configuración de la app, sin migrar.
pub fn open_raw(path: &Path) -> Result<Connection, String> {
    let conn = Connection::open(path)
        .map_err(|e| format!("No se pudo abrir la base de datos {}: {e}", path.display()))?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = ON;
         PRAGMA busy_timeout = 5000;",
    )
    .map_err(|e| format!("No se pudo configurar SQLite: {e}"))?;
    conn.create_scalar_function("natural_key", 1, FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC, |ctx| {
        Ok(natural_key(ctx.get_raw(0).as_str().unwrap_or_default()))
    })
    .map_err(|e| format!("No se pudo configurar SQLite: {e}"))?;
    Ok(conn)
}

/// Aplica las migraciones pendientes (cada una dentro de su transacción).
pub fn migrate(conn: &mut Connection) -> Result<(), String> {
    migrations()
        .to_latest(conn)
        .map_err(|e| format!("Error al migrar la base de datos: {e}"))
}

/// Base con un esquema antiguo, para probar la actualización.
#[cfg(test)]
pub fn create_at_version(path: &Path, version: usize) {
    migrations().to_version(&mut open_raw(path).unwrap(), version).unwrap();
}

pub fn open(data_dir: &Path) -> Result<Connection, String> {
    let mut conn = open_raw(&data_dir.join(DB_FILE))?;
    migrate(&mut conn)?;
    Ok(conn)
}

pub fn schema_version(conn: &Connection) -> i64 {
    conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap_or(0)
}

pub fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

// ---------- Errores ----------

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("Error de base de datos: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("{0}")]
    Msg(String),
}

impl Serialize for AppError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

pub type R<T> = Result<T, AppError>;

pub fn err<T>(msg: impl Into<String>) -> R<T> {
    Err(AppError::Msg(msg.into()))
}

pub fn is_unique_violation(e: &rusqlite::Error) -> bool {
    matches!(e, rusqlite::Error::SqliteFailure(f, _) if f.extended_code == 2067 || f.extended_code == 1555)
}

pub fn is_fk_violation(e: &rusqlite::Error) -> bool {
    // 787 = SQLITE_CONSTRAINT_FOREIGNKEY; 1811 = SQLITE_CONSTRAINT_TRIGGER (lo que devuelve ON DELETE RESTRICT).
    matches!(e, rusqlite::Error::SqliteFailure(f, _) if f.extended_code == 787 || f.extended_code == 1811)
}

// ---------- Utilidades de entrada ----------

/// Recorta y convierte las cadenas vacías en `None`.
pub fn clean(s: Option<String>) -> Option<String> {
    s.map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

pub fn required(s: &str, field: &str) -> R<String> {
    let v = s.trim();
    if v.is_empty() {
        err(format!("El campo «{field}» es obligatorio"))
    } else {
        Ok(v.to_string())
    }
}

/// Parte numérica inicial del número de carta ('45-A' → 45).
pub fn number_sort(number: &str) -> Option<i64> {
    let digits: String = number.trim().chars().take_while(|c| c.is_ascii_digit()).collect();
    digits.parse().ok()
}

/// Clave para ordenar números de carta como se leen: 2 < 10 < 45 < 45-A < LE2 < LE10.
pub fn natural_key(number: &str) -> String {
    let mut out = String::new();
    let mut digits = String::new();
    for c in number.trim().chars().chain(std::iter::once('\0')) {
        if c.is_ascii_digit() {
            digits.push(c);
            continue;
        }
        if !digits.is_empty() {
            out.push_str(&format!("{:0>12}", digits.trim_start_matches('0')));
            digits.clear();
        }
        if c != '\0' {
            out.extend(c.to_uppercase());
        }
    }
    out
}

// ---------- Historial ----------

pub fn log_history(conn: &Connection, entity: &str, entity_id: Option<i64>, action: &str, text: &str) -> R<()> {
    log_history_amount(conn, entity, entity_id, action, text, None)
}

/// Igual que `log_history`, guardando además un importe (céntimos) para la actividad reciente.
pub fn log_history_amount(
    conn: &Connection,
    entity: &str,
    entity_id: Option<i64>,
    action: &str,
    text: &str,
    amount: Option<i64>,
) -> R<()> {
    let detail = match amount {
        Some(a) => serde_json::json!({ "text": text, "amount": a }),
        None => serde_json::json!({ "text": text }),
    };
    conn.execute(
        "INSERT INTO history (entity, entity_id, action, detail_json, at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![entity, entity_id, action, detail.to_string(), now()],
    )?;
    Ok(())
}

/// Céntimos → "1.234,50 €" (con signo menos tipográfico si es negativo).
pub fn fmt_eur(cents: i64) -> String {
    let neg = cents < 0;
    let c = cents.unsigned_abs();
    let units = (c / 100).to_string();
    let mut grouped = String::new();
    for (i, ch) in units.chars().enumerate() {
        if i > 0 && (units.len() - i) % 3 == 0 {
            grouped.push('.');
        }
        grouped.push(ch);
    }
    format!("{}{},{:02} €", if neg { "−" } else { "" }, grouped, c % 100)
}

pub fn check_date(d: &str) -> R<()> {
    if chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d").is_err() {
        return err(format!("Fecha no válida: {d} (formato AAAA-MM-DD)"));
    }
    Ok(())
}

pub fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

// ---------- Búsqueda (FTS5) ----------

pub fn reindex_card(conn: &Connection, card_id: i64) -> R<()> {
    conn.execute("DELETE FROM cards_fts WHERE rowid = ?1", [card_id])?;
    conn.execute(
        "INSERT INTO cards_fts (rowid, player, collection, publisher, number, card_type, title)
         SELECT c.id, COALESCE(p.name, ''),
                co.name || ' ' || COALESCE(co.season, '') || COALESCE(' ' || (SELECT name FROM series WHERE id = co.series_id), ''), pu.name,
                c.number, c.card_type, COALESCE(c.title, '')
         FROM cards c
         JOIN collections co ON co.id = c.collection_id
         JOIN publishers pu ON pu.id = co.publisher_id
         LEFT JOIN players p ON p.id = c.player_id
         WHERE c.id = ?1",
        [card_id],
    )?;
    Ok(())
}

/// Reindexa todas las cartas que cumplen `where_sql` (con un único parámetro).
pub fn reindex_where(conn: &Connection, where_sql: &str, id: i64) -> R<()> {
    let sql = format!(
        "SELECT c.id FROM cards c JOIN collections co ON co.id = c.collection_id WHERE {where_sql}"
    );
    let ids: Vec<i64> = conn
        .prepare(&sql)?
        .query_map([id], |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    for cid in ids {
        reindex_card(conn, cid)?;
    }
    Ok(())
}

/// Convierte el texto del usuario en una consulta FTS5 segura con prefijos.
pub fn fts_query(input: &str) -> Option<String> {
    let terms: Vec<String> = input
        .split_whitespace()
        .map(|t| t.chars().filter(|c| c.is_alphanumeric() || *c == '-').collect::<String>())
        .filter(|t| !t.is_empty())
        .map(|t| format!("\"{t}\"*"))
        .collect();
    if terms.is_empty() {
        None
    } else {
        Some(terms.join(" "))
    }
}

pub fn exists(conn: &Connection, sql: &str, id: i64) -> R<bool> {
    Ok(conn.query_row(sql, [id], |_| Ok(())).optional()?.is_some())
}

/// Interpreta «sí/no» escrito de varias formas (importación y campos personalizados).
pub fn bool_word(v: &str) -> Option<bool> {
    match v.trim().to_lowercase().as_str() {
        "si" | "sí" | "s" | "yes" | "y" | "true" | "verdadero" | "1" | "x" | "✓" => Some(true),
        "no" | "n" | "false" | "falso" | "0" | "" => Some(false),
        _ => None,
    }
}
