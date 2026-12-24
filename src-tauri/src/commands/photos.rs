//! Comandos de fotografías, ajustes de imagen y mantenimiento.

use crate::db::{err, log_history, now, AppError, R};
use crate::photos;
use crate::AppState;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::State;

// ======================= Ajustes =======================

#[derive(Serialize, Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub struct PhotoSettings {
    pub max_side: u32,
    pub quality: u32,
}

impl Default for PhotoSettings {
    fn default() -> Self {
        Self { max_side: 2000, quality: 85 }
    }
}

pub(crate) fn setting(conn: &Connection, key: &str) -> R<Option<String>> {
    Ok(conn.query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| r.get(0)).optional()?)
}

pub(crate) fn set_setting(conn: &Connection, key: &str, value: &str) -> R<()> {
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}

pub fn photo_settings(conn: &Connection) -> R<PhotoSettings> {
    let d = PhotoSettings::default();
    let get = |k: &str, def: u32| -> R<u32> { Ok(setting(conn, k)?.and_then(|v| v.parse().ok()).unwrap_or(def)) };
    Ok(PhotoSettings { max_side: get("photo.max_side", d.max_side)?, quality: get("photo.quality", d.quality)? })
}

#[tauri::command]
pub async fn settings_get(state: State<'_, AppState>) -> R<PhotoSettings> {
    let conn = state.conn()?;
    photo_settings(&conn)
}

#[tauri::command]
pub async fn settings_set(state: State<'_, AppState>, input: PhotoSettings) -> R<()> {
    if !(400..=8000).contains(&input.max_side) {
        return err("El lado mayor debe estar entre 400 y 8.000 px");
    }
    if !(40..=100).contains(&input.quality) {
        return err("La calidad debe estar entre 40 y 100");
    }
    let conn = state.conn()?;
    set_setting(&conn, "photo.max_side", &input.max_side.to_string())?;
    set_setting(&conn, "photo.quality", &input.quality.to_string())?;
    Ok(())
}

// ======================= DTO =======================

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoDto {
    link_id: i64,
    photo_id: i64,
    sha256: String,
    ext: String,
    role: String,
    position: i64,
    width: i64,
    height: i64,
    bytes: i64,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    kind: TargetKind,
    id: i64,
}

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum TargetKind {
    Card,
    Copy,
}

impl Target {
    fn column(&self) -> &'static str {
        match self.kind {
            TargetKind::Card => "card_id",
            TargetKind::Copy => "copy_id",
        }
    }
}

pub fn list_photos(conn: &Connection, column: &str, id: i64) -> R<Vec<PhotoDto>> {
    let sql = format!(
        "SELECT l.id, p.id, p.sha256, p.ext, l.role, l.position, p.width, p.height, p.bytes
         FROM photo_links l JOIN photos p ON p.id = l.photo_id
         WHERE l.{column} = ?1
         ORDER BY CASE l.role WHEN 'anverso' THEN 0 WHEN 'reverso' THEN 1 ELSE 2 END, l.position, l.id"
    );
    let rows = conn
        .prepare(&sql)?
        .query_map([id], |r| {
            Ok(PhotoDto {
                link_id: r.get(0)?,
                photo_id: r.get(1)?,
                sha256: r.get(2)?,
                ext: r.get(3)?,
                role: r.get(4)?,
                position: r.get(5)?,
                width: r.get(6)?,
                height: r.get(7)?,
                bytes: r.get(8)?,
            })
        })?
        .collect::<Result<_, _>>()?;
    Ok(rows)
}

#[tauri::command]
pub async fn photos_list(state: State<'_, AppState>, target: Target) -> R<Vec<PhotoDto>> {
    let conn = state.conn()?;
    list_photos(&conn, target.column(), target.id)
}

// ======================= Alta =======================

const ROLES: [&str; 3] = ["anverso", "reverso", "detalle"];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoAddResult {
    link_id: i64,
    photo_id: i64,
    /// La foto ya existía en disco (mismo contenido): no se ha escrito nada nuevo.
    reused: bool,
    /// Ya estaba enlazada a este destino: no se ha creado un enlace nuevo.
    already_linked: bool,
}

/// Carta a la que pertenece el destino (para historial y portada).
fn card_of(conn: &Connection, target: Target) -> R<Option<i64>> {
    Ok(match target.kind {
        TargetKind::Card => conn.query_row("SELECT id FROM cards WHERE id = ?1", [target.id], |r| r.get(0)).optional()?,
        TargetKind::Copy => {
            conn.query_row("SELECT card_id FROM copies WHERE id = ?1", [target.id], |r| r.get(0)).optional()?
        }
    })
}

#[tauri::command]
pub async fn photo_add(state: State<'_, AppState>, target: Target, path: String, role: Option<String>) -> R<PhotoAddResult> {
    let role = role.unwrap_or_else(|| "anverso".into());
    if !ROLES.contains(&role.as_str()) {
        return err(format!("Tipo de fotografía no válido: {role}"));
    }
    let settings = {
        let conn = state.conn()?;
        if card_of(&conn, target)?.is_none() {
            return err("El destino de la fotografía no existe");
        }
        photo_settings(&conn)?
    };
    let data_dir = state.paths.data_dir.clone();
    let src = PathBuf::from(&path);

    // Decodificar y codificar fuera del bloqueo de la base de datos.
    let enc = tauri::async_runtime::spawn_blocking(move || {
        photos::encode_file(&src, settings.max_side, settings.quality as f32)
    })
    .await
    .map_err(|e| AppError::Msg(format!("Error interno al procesar la imagen: {e}")))?
    .map_err(AppError::Msg)?;

    let photo_path = data_dir.join(photos::rel_photo(&enc.sha256, "webp"));
    let thumb_path = data_dir.join(photos::rel_thumb(&enc.sha256));
    let wrote = photos::write_once(&photo_path, &enc.webp).map_err(AppError::Msg)?;
    photos::write_once(&thumb_path, &enc.thumb).map_err(AppError::Msg)?;

    let result = (|| -> R<PhotoAddResult> {
        let mut conn = state.conn()?;
        let tx = conn.transaction()?;
        let Some(card_id) = card_of(&tx, target)? else { return err("El destino de la fotografía no existe") };
        let existing: Option<i64> =
            tx.query_row("SELECT id FROM photos WHERE sha256 = ?1", [&enc.sha256], |r| r.get(0)).optional()?;
        let photo_id = match existing {
            Some(id) => id,
            None => {
                tx.execute(
                    "INSERT INTO photos (sha256, ext, width, height, bytes, created_at) VALUES (?1, 'webp', ?2, ?3, ?4, ?5)",
                    params![enc.sha256, enc.width, enc.height, enc.webp.len() as i64, now()],
                )?;
                tx.last_insert_rowid()
            }
        };
        let col = target.column();
        let linked: Option<i64> = tx
            .query_row(
                &format!("SELECT id FROM photo_links WHERE photo_id = ?1 AND {col} = ?2"),
                params![photo_id, target.id],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(link_id) = linked {
            tx.commit()?;
            return Ok(PhotoAddResult { link_id, photo_id, reused: true, already_linked: true });
        }
        let position: i64 = tx.query_row(
            &format!("SELECT COALESCE(MAX(position) + 1, 0) FROM photo_links WHERE {col} = ?1"),
            [target.id],
            |r| r.get(0),
        )?;
        tx.execute(
            &format!("INSERT INTO photo_links (photo_id, {col}, role, position) VALUES (?1, ?2, ?3, ?4)"),
            params![photo_id, target.id, role, position],
        )?;
        let link_id = tx.last_insert_rowid();
        if target.kind == TargetKind::Card {
            // Portada: la primera foto de la carta, o el primer anverso si la portada actual no lo es.
            tx.execute(
                "UPDATE cards SET cover_photo_id = ?1 WHERE id = ?2 AND (cover_photo_id IS NULL OR (?3 = 'anverso' AND
                   NOT EXISTS (SELECT 1 FROM photo_links WHERE card_id = ?2 AND photo_id = cards.cover_photo_id AND role = 'anverso')))",
                params![photo_id, target.id, role],
            )?;
        }
        let what = if target.kind == TargetKind::Card { "Fotografía" } else { "Fotografía de ejemplar" };
        log_history(&tx, "card", Some(card_id), "photo_added", &format!("{what} añadida ({role})"))?;
        tx.commit()?;
        Ok(PhotoAddResult { link_id, photo_id, reused: existing.is_some(), already_linked: false })
    })();

    if result.is_err() && wrote {
        // Si no llegó a registrarse, no dejar archivos huérfanos recién escritos.
        let conn = state.conn()?;
        let row: Option<i64> =
            conn.query_row("SELECT id FROM photos WHERE sha256 = ?1", [&enc.sha256], |r| r.get(0)).optional()?;
        if row.is_none() {
            photos::remove_files(&data_dir, &enc.sha256, "webp");
        }
    }
    result
}

// ======================= Edición y borrado =======================

/// Fotos sin ningún enlace: borra la fila y devuelve (sha, ext) para borrar los archivos tras confirmar.
pub fn collect_orphans(conn: &Connection, ids: &[i64]) -> R<Vec<(String, String)>> {
    let mut files = Vec::new();
    for &id in ids {
        let row: Option<(String, String)> = conn
            .query_row(
                "SELECT sha256, ext FROM photos p WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM photo_links WHERE photo_id = p.id)
                   AND NOT EXISTS (SELECT 1 FROM collections WHERE cover_photo_id = p.id)",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some(f) = row {
            conn.execute("DELETE FROM photos WHERE id = ?1", [id])?;
            files.push(f);
        }
    }
    Ok(files)
}

pub fn remove_orphan_files(data_dir: &Path, files: &[(String, String)]) {
    for (sha, ext) in files {
        photos::remove_files(data_dir, sha, ext);
    }
}

/// Ids de fotos enlazadas a una carta o a sus ejemplares (antes de borrarlos).
pub fn photo_ids_for_card(conn: &Connection, card_id: i64) -> R<Vec<i64>> {
    Ok(conn
        .prepare(
            "SELECT DISTINCT photo_id FROM photo_links
             WHERE card_id = ?1 OR copy_id IN (SELECT id FROM copies WHERE card_id = ?1)",
        )?
        .query_map([card_id], |r| r.get(0))?
        .collect::<Result<_, _>>()?)
}

pub fn photo_ids_for_copy(conn: &Connection, copy_id: i64) -> R<Vec<i64>> {
    Ok(conn
        .prepare("SELECT DISTINCT photo_id FROM photo_links WHERE copy_id = ?1")?
        .query_map([copy_id], |r| r.get(0))?
        .collect::<Result<_, _>>()?)
}

fn fix_cover(conn: &Connection, card_id: i64) -> R<()> {
    conn.execute(
        "UPDATE cards SET cover_photo_id = (
            SELECT photo_id FROM photo_links WHERE card_id = ?1
            ORDER BY CASE role WHEN 'anverso' THEN 0 WHEN 'reverso' THEN 1 ELSE 2 END, position, id LIMIT 1)
         WHERE id = ?1 AND (cover_photo_id IS NULL OR NOT EXISTS (
            SELECT 1 FROM photo_links WHERE card_id = ?1 AND photo_id = cards.cover_photo_id))",
        [card_id],
    )?;
    Ok(())
}

#[tauri::command]
pub async fn photo_remove(state: State<'_, AppState>, link_id: i64) -> R<()> {
    let files = {
        let mut conn = state.conn()?;
        let tx = conn.transaction()?;
        let link: Option<(i64, Option<i64>, Option<i64>)> = tx
            .query_row("SELECT photo_id, card_id, copy_id FROM photo_links WHERE id = ?1", [link_id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .optional()?;
        let Some((photo_id, card_id, copy_id)) = link else { return err("La fotografía no existe") };
        tx.execute("DELETE FROM photo_links WHERE id = ?1", [link_id])?;
        let owner = match (card_id, copy_id) {
            (Some(c), _) => Some(c),
            (None, Some(cp)) => tx.query_row("SELECT card_id FROM copies WHERE id = ?1", [cp], |r| r.get(0)).optional()?,
            _ => None,
        };
        if let Some(c) = card_id {
            fix_cover(&tx, c)?;
        }
        if let Some(c) = owner {
            log_history(&tx, "card", Some(c), "photo_removed", "Fotografía eliminada")?;
        }
        let files = collect_orphans(&tx, &[photo_id])?;
        tx.commit()?;
        files
    };
    remove_orphan_files(&state.paths.data_dir, &files);
    Ok(())
}

#[tauri::command]
pub async fn photo_set_role(state: State<'_, AppState>, link_id: i64, role: String) -> R<()> {
    if !ROLES.contains(&role.as_str()) {
        return err(format!("Tipo de fotografía no válido: {role}"));
    }
    let conn = state.conn()?;
    if conn.execute("UPDATE photo_links SET role = ?1 WHERE id = ?2", params![role, link_id])? == 0 {
        return err("La fotografía no existe");
    }
    Ok(())
}

#[tauri::command]
pub async fn card_set_cover(state: State<'_, AppState>, card_id: i64, photo_id: i64) -> R<()> {
    let conn = state.conn()?;
    let n = conn.execute(
        "UPDATE cards SET cover_photo_id = ?1 WHERE id = ?2
           AND EXISTS (SELECT 1 FROM photo_links WHERE card_id = ?2 AND photo_id = ?1)",
        params![photo_id, card_id],
    )?;
    if n == 0 {
        return err("La fotografía no pertenece a la carta");
    }
    Ok(())
}

// ======================= Mantenimiento =======================

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageUsage {
    photos: i64,
    photo_bytes: u64,
    thumb_bytes: u64,
    db_bytes: u64,
}

#[tauri::command]
pub async fn storage_usage(state: State<'_, AppState>) -> R<StorageUsage> {
    let photos_count: i64 = {
        let conn = state.conn()?;
        conn.query_row("SELECT COUNT(*) FROM photos", [], |r| r.get(0))?
    };
    let dir = state.paths.data_dir.clone();
    let (photo_bytes, thumb_bytes, db_bytes) = tauri::async_runtime::spawn_blocking(move || {
        let db: u64 = ["culecards.db", "culecards.db-wal"]
            .iter()
            .map(|f| std::fs::metadata(dir.join(f)).map(|m| m.len()).unwrap_or(0))
            .sum();
        (photos::dir_size(&dir.join("photos")), photos::dir_size(&dir.join("thumbs")), db)
    })
    .await
    .map_err(|e| AppError::Msg(e.to_string()))?;
    Ok(StorageUsage { photos: photos_count, photo_bytes, thumb_bytes, db_bytes })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RebuildResult {
    rebuilt: usize,
    failed: Vec<String>,
}

#[tauri::command]
pub async fn thumbs_rebuild(state: State<'_, AppState>) -> R<RebuildResult> {
    let list: Vec<(String, String)> = {
        let conn = state.conn()?;
        let rows = conn
            .prepare("SELECT sha256, ext FROM photos ORDER BY id")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<Result<_, _>>()?;
        rows
    };
    let dir = state.paths.data_dir.clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        let mut rebuilt = 0;
        let mut failed = Vec::new();
        for (sha, ext) in list {
            match photos::rebuild_thumb(&dir, &sha, &ext) {
                Ok(()) => rebuilt += 1,
                Err(e) => failed.push(format!("{}…: {e}", &sha[..12])),
            }
        }
        RebuildResult { rebuilt, failed }
    })
    .await
    .map_err(|e| AppError::Msg(e.to_string()))?;
    Ok(res)
}

#[tauri::command]
pub async fn db_compact(state: State<'_, AppState>) -> R<()> {
    let conn = state.conn()?;
    conn.execute_batch("VACUUM; PRAGMA wal_checkpoint(TRUNCATE);")?;
    Ok(())
}

// ======================= Portada de colección =======================

/// Pone como portada de la colección la imagen de `path` (se procesa igual que las fotos de cartas).
#[tauri::command]
pub async fn collection_set_cover(state: State<'_, AppState>, collection_id: i64, path: String) -> R<String> {
    let settings = {
        let conn = state.conn()?;
        if !crate::db::exists(&conn, "SELECT 1 FROM collections WHERE id = ?1", collection_id)? {
            return err("La colección no existe");
        }
        photo_settings(&conn)?
    };
    let data_dir = state.paths.data_dir.clone();
    let src = PathBuf::from(&path);
    let enc = tauri::async_runtime::spawn_blocking(move || photos::encode_file(&src, settings.max_side, settings.quality as f32))
        .await
        .map_err(|e| AppError::Msg(format!("Error interno al procesar la imagen: {e}")))?
        .map_err(AppError::Msg)?;
    photos::write_once(&data_dir.join(photos::rel_photo(&enc.sha256, "webp")), &enc.webp).map_err(AppError::Msg)?;
    photos::write_once(&data_dir.join(photos::rel_thumb(&enc.sha256)), &enc.thumb).map_err(AppError::Msg)?;
    let files = {
        let mut conn = state.conn()?;
        let tx = conn.transaction()?;
        let old: Option<i64> = tx
            .query_row("SELECT cover_photo_id FROM collections WHERE id = ?1", [collection_id], |r| r.get(0))
            .optional()?
            .flatten();
        let photo_id = match tx.query_row("SELECT id FROM photos WHERE sha256 = ?1", [&enc.sha256], |r| r.get::<_, i64>(0)).optional()? {
            Some(id) => id,
            None => {
                tx.execute(
                    "INSERT INTO photos (sha256, ext, width, height, bytes, created_at) VALUES (?1, 'webp', ?2, ?3, ?4, ?5)",
                    params![enc.sha256, enc.width, enc.height, enc.webp.len() as i64, now()],
                )?;
                tx.last_insert_rowid()
            }
        };
        tx.execute("UPDATE collections SET cover_photo_id = ?1 WHERE id = ?2", params![photo_id, collection_id])?;
        let files = match old {
            Some(o) if o != photo_id => collect_orphans(&tx, &[o])?,
            _ => vec![],
        };
        tx.commit()?;
        files
    };
    remove_orphan_files(&data_dir, &files);
    Ok(enc.sha256)
}

#[tauri::command]
pub async fn collection_remove_cover(state: State<'_, AppState>, collection_id: i64) -> R<()> {
    let files = {
        let mut conn = state.conn()?;
        let tx = conn.transaction()?;
        let old: Option<i64> = tx
            .query_row("SELECT cover_photo_id FROM collections WHERE id = ?1", [collection_id], |r| r.get(0))
            .optional()?
            .flatten();
        tx.execute("UPDATE collections SET cover_photo_id = NULL WHERE id = ?1", [collection_id])?;
        let files = match old {
            Some(o) => collect_orphans(&tx, &[o])?,
            None => vec![],
        };
        tx.commit()?;
        files
    };
    remove_orphan_files(&state.paths.data_dir, &files);
    Ok(())
}
