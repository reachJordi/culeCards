//! Copias de seguridad `.ccbak` (ARQUITECTURA §8).
//!
//! Un `.ccbak` es un ZIP con:
//! - `manifest.json`: formato, versión de app y de esquema, fecha, tipo, recuentos y SHA-256 + tamaño
//!   de cada entrada.
//! - `culecards.db`: instantánea consistente con `VACUUM INTO` (nunca el archivo vivo).
//! - `photos/ab/<sha>.<ext>`: originales (las miniaturas se regeneran al restaurar).
//!
//! La restauración extrae en `DATA_DIR/tmp/restore-…`, comprueba todo y solo entonces sustituye
//! los datos; si el intercambio falla, deshace los renombrados.

use super::photos::{set_setting, setting};
use crate::db::{self, err, log_history, AppError, R, DB_FILE};
use crate::photos::{hex, rebuild_thumb, rel_photo};
use crate::AppState;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const FORMAT: &str = "culecards-backup";
const FORMAT_VERSION: i64 = 1;
const EXT: &str = "ccbak";

// ======================= Estado y progreso =======================

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    /// create | restore | verify
    op: String,
    phase: String,
    done: u64,
    total: u64,
    kind: Option<String>,
}

#[derive(Default)]
pub struct BackupState {
    busy: AtomicBool,
    cancel: AtomicBool,
    progress: Mutex<Option<Progress>>,
}

/// Mientras exista, ninguna otra copia o restauración puede empezar.
struct Busy<'a>(&'a BackupState);
impl Drop for Busy<'_> {
    fn drop(&mut self) {
        if let Ok(mut p) = self.0.progress.lock() {
            *p = None;
        }
        self.0.busy.store(false, Ordering::SeqCst);
    }
}

impl BackupState {
    fn begin(&self) -> R<Busy<'_>> {
        if self.busy.swap(true, Ordering::SeqCst) {
            return err("Ya hay una copia de seguridad o una restauración en curso");
        }
        self.cancel.store(false, Ordering::SeqCst);
        Ok(Busy(self))
    }
}

/// Informa del progreso (eventos `backup-progress`) y permite cancelar.
pub struct Reporter<'a> {
    app: Option<&'a AppHandle>,
    state: Option<&'a BackupState>,
    base: Progress,
}

impl<'a> Reporter<'a> {
    fn silent() -> Self {
        Reporter { app: None, state: None, base: Progress::default() }
    }
    fn new(app: Option<&'a AppHandle>, state: &'a BackupState, op: &str, kind: Option<&str>) -> Self {
        Reporter {
            app,
            state: Some(state),
            base: Progress { op: op.into(), kind: kind.map(str::to_string), ..Default::default() },
        }
    }
    fn report(&self, phase: &str, done: u64, total: u64) {
        let p = Progress { phase: phase.into(), done, total, ..self.base.clone() };
        if let Some(s) = self.state {
            if let Ok(mut g) = s.progress.lock() {
                *g = Some(p.clone());
            }
        }
        if let Some(app) = self.app {
            let _ = app.emit("backup-progress", &p);
        }
    }
    fn check_cancel(&self) -> R<()> {
        if self.state.map(|s| s.cancel.load(Ordering::SeqCst)).unwrap_or(false) {
            return err("Operación cancelada");
        }
        Ok(())
    }
}

fn io_err(what: &str) -> impl Fn(std::io::Error) -> AppError + '_ {
    move |e| AppError::Msg(format!("{what}: {e}"))
}

fn zip_err(e: zip::result::ZipError) -> AppError {
    AppError::Msg(format!("El archivo de copia no es válido o está dañado ({e})"))
}

// ======================= Ajustes =======================

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct BackupSettings {
    /// Carpeta de destino; vacía = DATA_DIR/backups.
    dir: String,
    auto: bool,
    /// daily | weekly
    frequency: String,
    keep: u32,
    before_update: bool,
}

pub fn backup_settings(conn: &Connection) -> R<BackupSettings> {
    let get = |k: &str| setting(conn, k);
    Ok(BackupSettings {
        dir: get("backup.dir")?.unwrap_or_default(),
        auto: get("backup.auto")?.map(|v| v != "0").unwrap_or(true),
        frequency: get("backup.frequency")?.filter(|v| v == "weekly").unwrap_or_else(|| "daily".into()),
        keep: get("backup.keep")?.and_then(|v| v.parse().ok()).unwrap_or(10),
        before_update: get("backup.before_update")?.map(|v| v != "0").unwrap_or(true),
    })
}

fn dest_dir(conn: &Connection, data_dir: &Path) -> R<PathBuf> {
    let s = backup_settings(conn)?;
    let dir = if s.dir.trim().is_empty() { data_dir.join("backups") } else { PathBuf::from(s.dir.trim()) };
    fs::create_dir_all(&dir).map_err(|e| AppError::Msg(format!("No se puede usar la carpeta de copias {}: {e}", dir.display())))?;
    Ok(dir)
}

#[tauri::command]
pub async fn backup_settings_get(state: State<'_, AppState>) -> R<BackupSettings> {
    let conn = state.conn()?;
    backup_settings(&conn)
}

#[tauri::command]
pub async fn backup_settings_set(state: State<'_, AppState>, input: BackupSettings) -> R<()> {
    if !["daily", "weekly"].contains(&input.frequency.as_str()) {
        return err("Frecuencia no válida");
    }
    if !(1..=100).contains(&input.keep) {
        return err("El número de copias a conservar debe estar entre 1 y 100");
    }
    let dir = input.dir.trim().to_string();
    if !dir.is_empty() {
        let p = Path::new(&dir);
        if !p.is_absolute() {
            return err("Elige una carpeta completa (por ejemplo D:\\Copias\\CuleCards)");
        }
        fs::create_dir_all(p).map_err(|e| AppError::Msg(format!("No se puede usar esa carpeta: {e}")))?;
        let probe = p.join(".culecards-test");
        fs::write(&probe, b"ok").map_err(|e| AppError::Msg(format!("No se puede escribir en esa carpeta: {e}")))?;
        let _ = fs::remove_file(probe);
    }
    let conn = state.conn()?;
    set_setting(&conn, "backup.dir", &dir)?;
    set_setting(&conn, "backup.auto", if input.auto { "1" } else { "0" })?;
    set_setting(&conn, "backup.frequency", &input.frequency)?;
    set_setting(&conn, "backup.keep", &input.keep.to_string())?;
    set_setting(&conn, "backup.before_update", if input.before_update { "1" } else { "0" })?;
    Ok(())
}

// ======================= Manifiesto =======================

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    path: String,
    size: u64,
    sha256: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    format: String,
    format_version: i64,
    app_version: String,
    schema_version: i64,
    created_at: String,
    kind: String,
    cards: i64,
    copies: i64,
    photos: i64,
    entries: Vec<Entry>,
}

/// Rutas permitidas dentro de la copia (evita rutas que escapen de la carpeta al extraer).
fn valid_entry_path(p: &str) -> bool {
    if p == DB_FILE {
        return true;
    }
    let parts: Vec<&str> = p.split('/').collect();
    if parts.len() != 3 || parts[0] != "photos" {
        return false;
    }
    let (dir, file) = (parts[1], parts[2]);
    let Some((stem, ext)) = file.rsplit_once('.') else { return false };
    dir.len() == 2
        && stem.len() == 64
        && stem.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
        && stem.starts_with(dir)
        && ["webp", "jpg", "jpeg", "png"].contains(&ext)
}

// ======================= Crear =======================

fn snapshot(conn: &Connection, to: &Path) -> R<()> {
    let _ = fs::remove_file(to);
    conn.execute("VACUUM INTO ?1", [to.to_string_lossy()])?;
    Ok(())
}

struct SnapMeta {
    schema: i64,
    cards: i64,
    copies: i64,
    photos: Vec<(String, String)>,
}

fn snapshot_meta(path: &Path) -> R<SnapMeta> {
    let c = Connection::open(path)?;
    let schema = db::schema_version(&c);
    let cards = c.query_row("SELECT COUNT(*) FROM cards", [], |r| r.get(0))?;
    let copies = c.query_row("SELECT COUNT(*) FROM copies WHERE disposed_at IS NULL", [], |r| r.get(0))?;
    let photos = c
        .prepare("SELECT sha256, ext FROM photos ORDER BY id")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<Result<_, _>>()?;
    Ok(SnapMeta { schema, cards, copies, photos })
}

/// Copia `src` dentro del ZIP calculando a la vez su SHA-256.
fn add_file<W: Write + std::io::Seek>(zw: &mut ZipWriter<W>, name: &str, src: &Path, method: CompressionMethod) -> R<Entry> {
    let mut f = File::open(src).map_err(io_err(&format!("No se pudo leer {}", src.display())))?;
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    let opts = SimpleFileOptions::default().compression_method(method).large_file(len >= u32::MAX as u64);
    zw.start_file(name, opts).map_err(zip_err)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 256 * 1024];
    let mut size = 0u64;
    loop {
        let n = f.read(&mut buf).map_err(io_err("Error de lectura"))?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
        zw.write_all(&buf[..n]).map_err(io_err("Error al escribir la copia"))?;
        size += n as u64;
    }
    Ok(Entry { path: name.into(), size, sha256: hex(&h.finalize()) })
}

fn unique_name(dir: &Path) -> PathBuf {
    let stamp = chrono::Local::now().format("%Y-%m-%d-%H%M%S").to_string();
    let mut p = dir.join(format!("culecards-{stamp}.{EXT}"));
    let mut i = 2;
    while p.exists() {
        p = dir.join(format!("culecards-{stamp}-{i}.{EXT}"));
        i += 1;
    }
    p
}

/// Escribe el `.ccbak` a partir de una instantánea ya hecha. Escribe en `*.part` y renombra al final.
fn write_archive(snap: &Path, data_dir: &Path, out: &Path, kind: &str, app_version: &str, rep: &Reporter) -> R<Manifest> {
    let meta = snapshot_meta(snap)?;
    let part = out.with_extension(format!("{EXT}.part"));
    let result = (|| -> R<Manifest> {
        let file = File::create(&part).map_err(io_err("No se pudo crear el archivo de copia"))?;
        let mut zw = ZipWriter::new(BufWriter::new(file));
        let total = meta.photos.len() as u64 + 1;
        rep.report("Base de datos", 0, total);
        let mut entries = vec![add_file(&mut zw, DB_FILE, snap, CompressionMethod::Deflated)?];
        for (i, (sha, ext)) in meta.photos.iter().enumerate() {
            rep.check_cancel()?;
            let rel = rel_photo(sha, ext);
            let name = format!("photos/{}/{sha}.{ext}", &sha[..2]);
            let src = data_dir.join(&rel);
            if !src.is_file() {
                return err(format!("Falta la fotografía {name} en la carpeta de datos"));
            }
            // Las fotos ya están comprimidas (WebP/JPEG): se guardan sin recomprimir.
            entries.push(add_file(&mut zw, &name, &src, CompressionMethod::Stored)?);
            if i % 20 == 0 {
                rep.report("Fotografías", i as u64 + 1, total);
            }
        }
        let manifest = Manifest {
            format: FORMAT.into(),
            format_version: FORMAT_VERSION,
            app_version: app_version.into(),
            schema_version: meta.schema,
            created_at: db::now(),
            kind: kind.into(),
            cards: meta.cards,
            copies: meta.copies,
            photos: meta.photos.len() as i64,
            entries,
        };
        zw.start_file("manifest.json", SimpleFileOptions::default().compression_method(CompressionMethod::Deflated))
            .map_err(zip_err)?;
        zw.write_all(serde_json::to_string_pretty(&manifest).unwrap_or_default().as_bytes())
            .map_err(io_err("Error al escribir la copia"))?;
        let mut w = zw.finish().map_err(zip_err)?;
        w.flush().map_err(io_err("Error al escribir la copia"))?;
        w.into_inner().map_err(|e| AppError::Msg(format!("Error al escribir la copia: {e}")))?.sync_all().ok();
        Ok(manifest)
    })();
    match result {
        Ok(m) => {
            fs::rename(&part, out).map_err(io_err("No se pudo finalizar la copia"))?;
            Ok(m)
        }
        Err(e) => {
            let _ = fs::remove_file(&part);
            Err(e)
        }
    }
}

/// Crea una copia con la conexión dada (sujeta solo durante la instantánea si `release` lo permite).
/// Devuelve el elemento ya verificado.
pub fn create_with_conn(
    conn: &Connection,
    data_dir: &Path,
    out: Option<PathBuf>,
    kind: &str,
    app_version: &str,
    rep: &Reporter,
) -> R<BackupItem> {
    let dir = dest_dir(conn, data_dir)?;
    let out = out.unwrap_or_else(|| unique_name(&dir));
    let snap = data_dir.join("tmp").join(format!("snap-{}.db", std::process::id()));
    snapshot(conn, &snap)?;
    let res = finish_create(&snap, data_dir, &out, kind, app_version, rep);
    remove_db_files(&snap);
    res
}

fn finish_create(snap: &Path, data_dir: &Path, out: &Path, kind: &str, app_version: &str, rep: &Reporter) -> R<BackupItem> {
    let ok_db = integrity_ok(snap)?;
    if !ok_db {
        return err("La base de datos actual no supera la comprobación de integridad; no se ha creado la copia");
    }
    let manifest = write_archive(snap, data_dir, out, kind, app_version, rep)?;
    // Verificación inmediata: releer el archivo y comprobar cada SHA-256.
    rep.report("Verificando", 0, manifest.entries.len() as u64);
    let verified = verify_entries(out, &manifest, None, false, rep).is_ok();
    if kind != "exportacion" {
        write_sidecar(out, verified);
    }
    if !verified {
        return err("La copia se ha escrito pero no supera la verificación. Revisa el disco de destino.");
    }
    item_from(out, &manifest)
}

fn remove_db_files(p: &Path) {
    let _ = fs::remove_file(p);
    for suffix in ["-wal", "-shm"] {
        let _ = fs::remove_file(PathBuf::from(format!("{}{suffix}", p.display())));
    }
}

fn integrity_ok(p: &Path) -> R<bool> {
    let c = Connection::open(p)?;
    let r: String = c.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
    Ok(r == "ok")
}

/// Crea una copia sujetando la base solo durante la instantánea.
fn run_create(state: &AppState, app: Option<&AppHandle>, version: &str, kind: &str, out: Option<PathBuf>) -> R<BackupItem> {
    let _busy = state.backup.begin()?;
    let rep = Reporter::new(app, &state.backup, "create", Some(kind));
    let data_dir = state.paths.data_dir.clone();
    let snap = data_dir.join("tmp").join(format!("snap-{}.db", std::process::id()));
    let (out, keep) = {
        let conn = state.conn()?;
        let dir = dest_dir(&conn, &data_dir)?;
        let keep = backup_settings(&conn)?.keep;
        rep.report("Base de datos", 0, 1);
        snapshot(&conn, &snap)?;
        (out.unwrap_or_else(|| unique_name(&dir)), keep)
    };
    let res = finish_create(&snap, &data_dir, &out, kind, version, &rep);
    remove_db_files(&snap);
    let item = res?;
    if kind == "automatica" {
        if let Some(dir) = out.parent() {
            prune(dir, keep as usize);
        }
    }
    if let Ok(conn) = state.conn() {
        let what = match kind {
            "automatica" => "Copia automática creada",
            "exportacion" => "Exportación completa creada",
            _ => "Copia de seguridad creada",
        };
        let _ = log_history(&conn, "system", None, "backup", &format!("{what} · {}", item.file));
    }
    Ok(item)
}

fn app_version(app: &AppHandle) -> String {
    app.package_info().version.to_string()
}

/// Conserva solo las `keep` copias automáticas más recientes.
fn prune(dir: &Path, keep: usize) {
    let mut autos: Vec<BackupItem> = list_dir(dir).into_iter().filter(|b| b.kind == "automatica").collect();
    autos.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    for old in autos.into_iter().skip(keep) {
        delete_files(Path::new(&old.path));
    }
}

#[tauri::command]
pub async fn backup_create(app: AppHandle) -> R<BackupItem> {
    tauri::async_runtime::spawn_blocking(move || run_create(&app.state::<AppState>(), Some(&app), &app_version(&app), "manual", None))
        .await
        .map_err(|e| AppError::Msg(e.to_string()))?
}

/// Exportación completa a un archivo elegido por el usuario (mismo formato que una copia).
#[tauri::command]
pub async fn export_full(app: AppHandle, path: String) -> R<BackupItem> {
    let mut p = PathBuf::from(path.trim());
    if !p.is_absolute() {
        return err("Ruta de destino no válida");
    }
    if p.extension().map(|e| e != EXT).unwrap_or(true) {
        p.set_extension(EXT);
    }
    tauri::async_runtime::spawn_blocking(move || run_create(&app.state::<AppState>(), Some(&app), &app_version(&app), "exportacion", Some(p)))
        .await
        .map_err(|e| AppError::Msg(e.to_string()))?
}

#[tauri::command]
pub async fn backup_cancel(state: State<'_, AppState>) -> R<()> {
    state.backup.cancel.store(true, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
pub async fn backup_status(state: State<'_, AppState>) -> R<Option<Progress>> {
    Ok(state.backup.progress.lock().ok().and_then(|p| p.clone()))
}

// ======================= Listado =======================

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct BackupItem {
    file: String,
    path: String,
    kind: String,
    created_at: String,
    size: u64,
    app_version: String,
    schema_version: i64,
    cards: i64,
    copies: i64,
    photos: i64,
    verified_at: Option<String>,
    verified_ok: Option<bool>,
    /// El archivo no se puede leer como copia.
    broken: bool,
}

impl BackupItem {
    pub fn file(&self) -> &str {
        &self.file
    }
}

fn sidecar(p: &Path) -> PathBuf {
    PathBuf::from(format!("{}.verified", p.display()))
}

fn write_sidecar(p: &Path, ok: bool) {
    let _ = fs::write(sidecar(p), serde_json::json!({ "at": db::now(), "ok": ok }).to_string());
}

fn read_sidecar(p: &Path) -> (Option<String>, Option<bool>) {
    let v: Option<serde_json::Value> = fs::read_to_string(sidecar(p)).ok().and_then(|t| serde_json::from_str(&t).ok());
    match v {
        Some(v) => (v.get("at").and_then(|a| a.as_str()).map(str::to_string), v.get("ok").and_then(|o| o.as_bool())),
        None => (None, None),
    }
}

fn delete_files(p: &Path) {
    let _ = fs::remove_file(p);
    let _ = fs::remove_file(sidecar(p));
}

fn read_manifest(path: &Path) -> R<Manifest> {
    let f = File::open(path).map_err(io_err("No se pudo abrir la copia"))?;
    let mut zip = ZipArchive::new(f).map_err(zip_err)?;
    let mut entry = zip.by_name("manifest.json").map_err(|_| AppError::Msg("La copia no tiene manifiesto: no es un archivo .ccbak válido".into()))?;
    let mut text = String::new();
    entry.read_to_string(&mut text).map_err(io_err("No se pudo leer el manifiesto"))?;
    let m: Manifest = serde_json::from_str(&text).map_err(|_| AppError::Msg("El manifiesto de la copia está dañado".into()))?;
    if m.format != FORMAT {
        return err("El archivo no es una copia de CULÉ CARDS");
    }
    if m.format_version > FORMAT_VERSION {
        return err("La copia se creó con una versión más nueva de la aplicación");
    }
    Ok(m)
}

fn item_from(path: &Path, m: &Manifest) -> R<BackupItem> {
    let (verified_at, verified_ok) = read_sidecar(path);
    Ok(BackupItem {
        file: path.file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default(),
        path: path.display().to_string(),
        kind: m.kind.clone(),
        created_at: m.created_at.clone(),
        size: fs::metadata(path).map(|x| x.len()).unwrap_or(0),
        app_version: m.app_version.clone(),
        schema_version: m.schema_version,
        cards: m.cards,
        copies: m.copies,
        photos: m.photos,
        verified_at,
        verified_ok,
        broken: false,
    })
}

fn list_dir(dir: &Path) -> Vec<BackupItem> {
    let Ok(rd) = fs::read_dir(dir) else { return vec![] };
    let mut items: Vec<BackupItem> = rd
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file() && p.extension().map(|e| e == EXT).unwrap_or(false))
        .map(|p| match read_manifest(&p).and_then(|m| item_from(&p, &m)) {
            Ok(item) => item,
            Err(_) => BackupItem {
                file: p.file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default(),
                path: p.display().to_string(),
                kind: "desconocida".into(),
                created_at: fs::metadata(&p)
                    .and_then(|m| m.modified())
                    .map(|t| chrono::DateTime::<chrono::Utc>::from(t).to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
                    .unwrap_or_default(),
                size: fs::metadata(&p).map(|x| x.len()).unwrap_or(0),
                app_version: String::new(),
                schema_version: 0,
                cards: 0,
                copies: 0,
                photos: 0,
                verified_at: None,
                verified_ok: Some(false),
                broken: true,
            },
        })
        .collect();
    items.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    items
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupList {
    dir: String,
    items: Vec<BackupItem>,
    total_bytes: u64,
    free_bytes: Option<u64>,
    data_bytes: u64,
    /// Fecha prevista de la próxima automática (RFC 3339), si está activada.
    next_auto: Option<String>,
    settings: BackupSettings,
}

fn last_auto(items: &[BackupItem]) -> Option<chrono::DateTime<chrono::FixedOffset>> {
    items
        .iter()
        .filter(|b| b.kind == "automatica")
        .filter_map(|b| chrono::DateTime::parse_from_rfc3339(&b.created_at).ok())
        .max()
}

/// La siguiente automática: diaria = al abrir en un día distinto; semanal = 7 días después.
fn next_auto_time(s: &BackupSettings, items: &[BackupItem]) -> Option<chrono::DateTime<chrono::Local>> {
    if !s.auto {
        return None;
    }
    let Some(last) = last_auto(items) else { return Some(chrono::Local::now()) };
    let last = last.with_timezone(&chrono::Local);
    Some(if s.frequency == "weekly" {
        last + chrono::Duration::days(7)
    } else {
        let next_day = last.date_naive().succ_opt().unwrap_or(last.date_naive());
        next_day.and_hms_opt(0, 0, 0).and_then(|d| d.and_local_timezone(chrono::Local).earliest()).unwrap_or(last)
    })
}

#[tauri::command]
pub async fn backup_list(state: State<'_, AppState>) -> R<BackupList> {
    let data_dir = state.paths.data_dir.clone();
    let (dir, settings) = {
        let conn = state.conn()?;
        (dest_dir(&conn, &data_dir)?, backup_settings(&conn)?)
    };
    let items = list_dir(&dir);
    let next_auto = next_auto_time(&settings, &items).map(|t| t.to_rfc3339_opts(chrono::SecondsFormat::Secs, false));
    let data_bytes = fs::metadata(data_dir.join(DB_FILE)).map(|m| m.len()).unwrap_or(0) + crate::photos::dir_size(&data_dir.join("photos"));
    Ok(BackupList {
        dir: dir.display().to_string(),
        total_bytes: items.iter().map(|i| i.size).sum(),
        free_bytes: fs2::available_space(&dir).ok(),
        data_bytes,
        items,
        next_auto,
        settings,
    })
}

#[tauri::command]
pub async fn backup_delete(state: State<'_, AppState>, path: String) -> R<()> {
    let dir = {
        let conn = state.conn()?;
        dest_dir(&conn, &state.paths.data_dir)?
    };
    let p = PathBuf::from(&path);
    let inside = p.parent().and_then(|d| d.canonicalize().ok()) == dir.canonicalize().ok();
    if !inside || p.extension().map(|e| e != EXT).unwrap_or(true) || !p.is_file() {
        return err("Solo se pueden borrar copias de la carpeta de copias");
    }
    delete_files(&p);
    Ok(())
}

// ======================= Verificar =======================

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    label: String,
    ok: bool,
    detail: String,
}

fn check(label: &str, ok: bool, detail: impl Into<String>) -> Check {
    Check { label: label.into(), ok, detail: detail.into() }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyReport {
    ok: bool,
    checks: Vec<Check>,
    item: Option<BackupItem>,
    needed_bytes: u64,
    free_bytes: Option<u64>,
}

/// Comprueba tamaño y SHA-256 de cada entrada; si `extract_to` tiene valor, además las extrae allí.
fn verify_entries(path: &Path, m: &Manifest, extract_to: Option<&Path>, db_only: bool, rep: &Reporter) -> R<u64> {
    let f = File::open(path).map_err(io_err("No se pudo abrir la copia"))?;
    let mut zip = ZipArchive::new(f).map_err(zip_err)?;
    let listed: HashSet<&str> = m.entries.iter().map(|e| e.path.as_str()).collect();
    if listed.len() != m.entries.len() {
        return err("El manifiesto tiene entradas repetidas");
    }
    for i in 0..zip.len() {
        let name = zip.by_index_raw(i).map_err(zip_err)?.name().to_string();
        if name != "manifest.json" && !listed.contains(name.as_str()) {
            return err(format!("La copia contiene un archivo no previsto: {name}"));
        }
    }
    let total = m.entries.len() as u64;
    let mut bytes = 0u64;
    let mut buf = vec![0u8; 256 * 1024];
    for (i, e) in m.entries.iter().enumerate() {
        rep.check_cancel()?;
        if !valid_entry_path(&e.path) {
            return err(format!("Ruta no válida en la copia: {}", e.path));
        }
        let mut entry = zip.by_name(&e.path).map_err(|_| AppError::Msg(format!("Falta {} en la copia", e.path)))?;
        let mut out = match extract_to.filter(|_| !db_only || e.path == DB_FILE) {
            Some(dir) => {
                let target = dir.join(e.path.replace('/', std::path::MAIN_SEPARATOR_STR));
                if let Some(parent) = target.parent() {
                    fs::create_dir_all(parent).map_err(io_err("No se pudo extraer la copia"))?;
                }
                Some(BufWriter::new(File::create(&target).map_err(io_err("No se pudo extraer la copia"))?))
            }
            None => None,
        };
        let mut h = Sha256::new();
        let mut size = 0u64;
        loop {
            let n = entry.read(&mut buf).map_err(|e2| AppError::Msg(format!("{} está dañado: {e2}", e.path)))?;
            if n == 0 {
                break;
            }
            h.update(&buf[..n]);
            if let Some(w) = out.as_mut() {
                w.write_all(&buf[..n]).map_err(io_err("No se pudo extraer la copia"))?;
            }
            size += n as u64;
        }
        if let Some(mut w) = out {
            w.flush().map_err(io_err("No se pudo extraer la copia"))?;
        }
        if size != e.size || hex(&h.finalize()) != e.sha256 {
            return err(format!("{} no coincide con el manifiesto (archivo alterado o dañado)", e.path));
        }
        bytes += size;
        if i % 20 == 0 {
            rep.report(if extract_to.is_some() { "Extrayendo y comprobando" } else { "Comprobando archivos" }, i as u64 + 1, total);
        }
    }
    Ok(bytes)
}

/// Comprobaciones sobre la base de datos extraída.
fn check_db(db_path: &Path, m: &Manifest) -> Vec<Check> {
    let mut out = vec![];
    let conn = match Connection::open(db_path) {
        Ok(c) => c,
        Err(e) => {
            out.push(check("Base de datos íntegra", false, format!("No se puede abrir: {e}")));
            return out;
        }
    };
    match conn.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0)) {
        Ok(r) if r == "ok" => {
            let fk: i64 = conn
                .prepare("PRAGMA foreign_key_check")
                .and_then(|mut s| s.query_map([], |_| Ok(())).map(|it| it.count() as i64))
                .unwrap_or(-1);
            if fk == 0 {
                out.push(check("Base de datos íntegra", true, "integrity_check y foreign_key_check correctos"));
            } else {
                out.push(check("Base de datos íntegra", false, format!("{fk} referencias rotas")));
            }
        }
        Ok(r) => out.push(check("Base de datos íntegra", false, r)),
        Err(e) => out.push(check("Base de datos íntegra", false, e.to_string())),
    }
    let v = db::schema_version(&conn);
    let exp = db::expected_schema_version();
    out.push(if v > exp {
        check("Versión de esquema", false, format!("{v} · creada con una versión más nueva de la app (esta usa {exp})"))
    } else if v < exp {
        check("Versión de esquema", true, format!("{v} · se actualizará a {exp} al restaurar"))
    } else {
        check("Versión de esquema", true, format!("{v} · compatible"))
    });
    let in_zip: HashSet<String> = m.entries.iter().map(|e| e.path.clone()).collect();
    match conn
        .prepare("SELECT sha256, ext FROM photos")
        .and_then(|mut s| s.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?.collect::<Result<Vec<_>, _>>())
    {
        Ok(rows) => {
            let present = rows
                .iter()
                .filter(|(sha, ext)| sha.len() >= 2 && in_zip.contains(&format!("photos/{}/{sha}.{ext}", &sha[..2])))
                .count();
            out.push(check("Fotografías", present == rows.len(), format!("{present} de {}", rows.len())));
        }
        Err(e) => out.push(check("Fotografías", false, e.to_string())),
    }
    out
}

fn fmt_bytes(b: u64) -> String {
    let mb = b as f64 / 1024.0 / 1024.0;
    if mb >= 1024.0 {
        format!("{:.2} GB", mb / 1024.0).replace('.', ",")
    } else {
        format!("{mb:.1} MB").replace('.', ",")
    }
}

fn run_verify(
    state: &AppState,
    app: Option<&AppHandle>,
    path: &Path,
    extract_to: Option<&Path>,
    keep_current: bool,
) -> R<(VerifyReport, Option<Manifest>)> {
    let rep = Reporter::new(app, &state.backup, if extract_to.is_some() { "restore" } else { "verify" }, None);
    let data_dir = state.paths.data_dir.clone();
    let mut checks = vec![];
    let m = match read_manifest(path) {
        Ok(m) => m,
        Err(e) => {
            checks.push(check("Archivo completo", false, e.to_string()));
            return Ok((VerifyReport { ok: false, checks, item: None, needed_bytes: 0, free_bytes: None }, None));
        }
    };
    let needed: u64 = m.entries.iter().map(|e| e.size).sum();
    // Espacio: extraer la copia (y, si se pide, copiar antes los datos actuales).
    let current = if keep_current {
        fs::metadata(data_dir.join(DB_FILE)).map(|x| x.len()).unwrap_or(0) + crate::photos::dir_size(&data_dir.join("photos"))
    } else {
        0
    };
    let free = fs2::available_space(&data_dir).ok();
    let tmp_db;
    let own_tmp;
    match extract_to {
        Some(dir) => {
            tmp_db = dir.join(DB_FILE);
            own_tmp = None;
        }
        None => {
            let d = data_dir.join("tmp").join(format!("verify-{}", std::process::id()));
            let _ = fs::remove_dir_all(&d);
            tmp_db = d.join(DB_FILE);
            own_tmp = Some(d);
        }
    }
    // Para verificar sin restaurar solo se extrae la base; las fotos se comprueban leyéndolas.
    let target = extract_to.or(own_tmp.as_deref()).expect("carpeta de trabajo");
    let entries_res = verify_entries(path, &m, Some(target), extract_to.is_none(), &rep);
    match &entries_res {
        Ok(_) => checks.push(check("Archivo completo", true, format!("{} archivos · SHA-256 correcto", m.entries.len()))),
        Err(e) => checks.push(check("Archivo completo", false, e.to_string())),
    }
    if entries_res.is_ok() {
        rep.report("Comprobando la base de datos", 0, 1);
        checks.extend(check_db(&tmp_db, &m));
    }
    let space_ok = free.map(|f| f > needed + current + 50 * 1024 * 1024).unwrap_or(true);
    checks.push(check(
        "Espacio en disco",
        space_ok,
        format!("{} necesarios{}", fmt_bytes(needed + current), free.map(|f| format!(" · {} libres", fmt_bytes(f))).unwrap_or_default()),
    ));
    if let Some(d) = own_tmp {
        let _ = fs::remove_dir_all(d);
    }
    let ok = checks.iter().all(|c| c.ok);
    if extract_to.is_none() && path.parent().is_some() {
        write_sidecar(path, ok);
    }
    let item = item_from(path, &m).ok();
    Ok((VerifyReport { ok, checks, item, needed_bytes: needed, free_bytes: free }, Some(m)))
}

#[tauri::command]
pub async fn backup_verify(app: AppHandle, path: String) -> R<VerifyReport> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let _busy = state.backup.begin()?;
        run_verify(&state, Some(&app), Path::new(&path), None, false).map(|r| r.0)
    })
    .await
    .map_err(|e| AppError::Msg(e.to_string()))?
}

// ======================= Restaurar =======================

fn rename_retry(from: &Path, to: &Path) -> std::io::Result<()> {
    let mut last = None;
    for _ in 0..10 {
        match fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(e) => {
                last = Some(e);
                std::thread::sleep(std::time::Duration::from_millis(200));
            }
        }
    }
    Err(last.unwrap())
}

fn run_restore(state: &AppState, app: Option<&AppHandle>, version: &str, path: &Path, keep_current: bool) -> R<VerifyReport> {
    let _busy = state.backup.begin()?;
    let data_dir = state.paths.data_dir.clone();
    let work = data_dir.join("tmp").join(format!("restore-{}", chrono::Local::now().format("%Y%m%d%H%M%S")));
    let _ = fs::remove_dir_all(&work);
    fs::create_dir_all(&work).map_err(io_err("No se pudo preparar la restauración"))?;
    let cleanup = |w: &Path| {
        let _ = fs::remove_dir_all(w);
    };

    // 1-5 · Extraer y comprobar sin tocar los datos actuales.
    let (report, manifest) = match run_verify(state, app, path, Some(&work), keep_current) {
        Ok(r) => r,
        Err(e) => {
            cleanup(&work);
            return Err(e);
        }
    };
    if !report.ok {
        cleanup(&work);
        return Ok(report);
    }
    let manifest = manifest.expect("manifiesto verificado");
    let restored_db = work.join(DB_FILE);
    if manifest.schema_version < db::expected_schema_version() {
        let res = db::open_raw(&restored_db).and_then(|mut c| db::migrate(&mut c));
        if let Err(e) = res {
            cleanup(&work);
            return err(format!("No se pudo actualizar la copia a la versión actual: {e}"));
        }
    }
    let _ = fs::create_dir_all(work.join("photos"));
    let rep = Reporter::new(app, &state.backup, "restore", None);

    // 6 · Copia previa opcional y sustitución, con la base bloqueada.
    {
        let mut guard = state.conn()?;
        if keep_current {
            rep.report("Copia de los datos actuales", 0, 1);
            let silent = Reporter::silent();
            if let Err(e) = create_with_conn(&guard, &data_dir, None, "antes_restaurar", version, &silent) {
                cleanup(&work);
                return err(format!("No se pudo copiar los datos actuales; no se ha restaurado nada: {e}"));
            }
        }
        rep.report("Sustituyendo los datos", 0, 1);
        let old_conn = std::mem::replace(&mut *guard, Connection::open_in_memory()?);
        if let Err((_, e)) = old_conn.close() {
            *guard = db::open(&data_dir).map_err(AppError::Msg)?;
            cleanup(&work);
            return err(format!("No se pudo cerrar la base de datos actual: {e}"));
        }
        let live_db = data_dir.join(DB_FILE);
        let old_db = data_dir.join(format!("{DB_FILE}.old"));
        let live_photos = data_dir.join("photos");
        let old_photos = data_dir.join("photos.old");
        remove_db_files(&old_db);
        let _ = fs::remove_dir_all(&old_photos);
        for s in ["-wal", "-shm"] {
            let _ = fs::remove_file(PathBuf::from(format!("{}{s}", live_db.display())));
        }

        let swap = (|| -> std::io::Result<u8> {
            rename_retry(&live_db, &old_db)?;
            if let Err(e) = rename_retry(&live_photos, &old_photos) {
                let _ = rename_retry(&old_db, &live_db);
                return Err(e);
            }
            let step = (|| {
                rename_retry(&restored_db, &live_db)?;
                rename_retry(&work.join("photos"), &live_photos)
            })();
            if let Err(e) = step {
                let _ = fs::remove_file(&live_db);
                let _ = fs::remove_dir_all(&live_photos);
                let _ = rename_retry(&old_db, &live_db);
                let _ = rename_retry(&old_photos, &live_photos);
                return Err(e);
            }
            Ok(0)
        })();
        if let Err(e) = swap {
            *guard = db::open(&data_dir).map_err(AppError::Msg)?;
            cleanup(&work);
            return err(format!("No se pudieron sustituir los datos; se mantienen los actuales: {e}"));
        }
        match db::open(&data_dir) {
            Ok(c) => *guard = c,
            Err(e) => {
                // Deshacer: volver a los datos anteriores.
                remove_db_files(&live_db);
                let _ = fs::remove_dir_all(&live_photos);
                let _ = rename_retry(&old_db, &live_db);
                let _ = rename_retry(&old_photos, &live_photos);
                *guard = db::open(&data_dir).map_err(AppError::Msg)?;
                cleanup(&work);
                return err(format!("La copia restaurada no se pudo abrir; se mantienen los datos anteriores: {e}"));
            }
        }
        let _ = log_history(&guard, "system", None, "restore", &format!("Datos restaurados desde {}", path.file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default()));
        remove_db_files(&old_db);
        let _ = fs::remove_dir_all(&old_photos);
    }
    cleanup(&work);

    // Miniaturas: las que falten se regeneran; las que sobran se borran.
    let list: Vec<(String, String)> = {
        let conn = state.conn()?;
        let rows = conn
            .prepare("SELECT sha256, ext FROM photos ORDER BY id")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<Result<_, _>>()?;
        rows
    };
    let keep: HashSet<String> = list.iter().map(|(s, _)| format!("{s}.webp")).collect();
    let total = list.len() as u64;
    for (i, (sha, ext)) in list.iter().enumerate() {
        if !data_dir.join(crate::photos::rel_thumb(sha)).is_file() {
            let _ = rebuild_thumb(&data_dir, sha, ext);
        }
        if i % 20 == 0 {
            rep.report("Regenerando miniaturas", i as u64 + 1, total);
        }
    }
    if let Ok(rd) = fs::read_dir(data_dir.join("thumbs")) {
        for sub in rd.flatten().filter(|e| e.path().is_dir()) {
            if let Ok(files) = fs::read_dir(sub.path()) {
                for f in files.flatten() {
                    if !keep.contains(&f.file_name().to_string_lossy().into_owned()) {
                        let _ = fs::remove_file(f.path());
                    }
                }
            }
        }
    }
    Ok(report)
}

#[tauri::command]
pub async fn backup_restore(app: AppHandle, path: String, keep_current: bool) -> R<VerifyReport> {
    tauri::async_runtime::spawn_blocking(move || run_restore(&app.state::<AppState>(), Some(&app), &app_version(&app), Path::new(&path), keep_current))
        .await
        .map_err(|e| AppError::Msg(e.to_string()))?
}

// ======================= Arranque =======================

/// Antes de migrar una base existente a un esquema más nuevo (ARQUITECTURA §8).
pub fn before_update(conn: &Connection, data_dir: &Path, app_version: &str) -> R<Option<BackupItem>> {
    let enabled = backup_settings(conn).map(|s| s.before_update).unwrap_or(true);
    if !enabled {
        return Ok(None);
    }
    create_with_conn(conn, data_dir, None, "antes_actualizar", app_version, &Reporter::silent()).map(Some)
}

/// Copia automática al abrir, si toca. Se lanza en segundo plano tras crear la ventana.
pub fn auto_on_start(app: AppHandle) {
    tauri::async_runtime::spawn_blocking(move || {
        std::thread::sleep(std::time::Duration::from_secs(4));
        let state = app.state::<AppState>();
        let due = (|| -> R<bool> {
            let conn = state.conn()?;
            let s = backup_settings(&conn)?;
            let cards: i64 = conn.query_row("SELECT COUNT(*) FROM cards", [], |r| r.get(0))?;
            if !s.auto || cards == 0 {
                return Ok(false);
            }
            let dir = dest_dir(&conn, &state.paths.data_dir)?;
            drop(conn);
            let items = list_dir(&dir);
            Ok(next_auto_time(&s, &items).map(|t| t <= chrono::Local::now()).unwrap_or(false))
        })();
        match due {
            Ok(true) => {
                let res = run_create(&state, Some(&app), &app_version(&app), "automatica", None);
                let _ = app.emit("backup-auto", serde_json::json!({ "ok": res.is_ok(), "error": res.as_ref().err().map(|e| e.to_string()) }));
                if let Err(e) = res {
                    if let Ok(conn) = state.conn() {
                        let _ = log_history(&conn, "system", None, "backup_failed", &format!("La copia automática falló: {e}"));
                    }
                }
            }
            Ok(false) => {}
            Err(e) => {
                if let Ok(conn) = state.conn() {
                    let _ = log_history(&conn, "system", None, "backup_failed", &format!("La copia automática falló: {e}"));
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::{count, TestApp};

    /// Dos cartas con ejemplar y una foto original en disco.
    fn app_with_data() -> (TestApp, String) {
        let app = TestApp::new();
        let bytes = b"foto original";
        let sha = hex(&Sha256::digest(bytes));
        let photo = app.dir.join(rel_photo(&sha, "jpg"));
        fs::create_dir_all(photo.parent().unwrap()).unwrap();
        fs::write(&photo, bytes).unwrap();
        app.sql(&format!(
            "INSERT INTO publishers (id, name) VALUES (1, 'Panini');
             INSERT INTO collections (id, publisher_id, name, season, created_at) VALUES (1, 1, 'Liga', '2025-2026', '');
             INSERT INTO photos (id, sha256, ext, width, height, bytes, created_at) VALUES (1, '{sha}', 'jpg', 1, 1, {}, '');
             INSERT INTO cards (id, collection_id, number, cover_photo_id, created_at, updated_at) VALUES (1, 1, '1', 1, '', ''), (2, 1, '2', NULL, '', '');
             INSERT INTO copies (card_id, created_at) VALUES (1, ''), (2, '');",
            bytes.len()
        ));
        (app, rel_photo(&sha, "jpg").to_string_lossy().into_owned())
    }

    fn backup(app: &TestApp, kind: &str) -> PathBuf {
        PathBuf::from(run_create(&app.state, None, "test", kind, None).unwrap().path)
    }

    #[test]
    fn copiar_y_restaurar_devuelve_cartas_y_fotos() {
        let (app, photo) = app_with_data();
        let file = backup(&app, "manual");

        // Se pierde todo después de la copia.
        app.sql("DELETE FROM cards; DELETE FROM photos;");
        fs::remove_file(app.dir.join(&photo)).unwrap();

        let r = run_restore(&app.state, None, "test", &file, false).unwrap();
        assert!(r.ok);
        assert_eq!(count(&app, "cards"), 2);
        assert_eq!(count(&app, "copies"), 2);
        assert_eq!(fs::read(app.dir.join(&photo)).unwrap(), b"foto original");
        // No quedan restos de los datos anteriores ni de la extracción.
        assert!(!app.dir.join(format!("{DB_FILE}.old")).exists());
        assert!(!app.dir.join("photos.old").exists());
    }

    #[test]
    fn restaurar_guarda_antes_los_datos_actuales() {
        let (app, _) = app_with_data();
        let file = backup(&app, "manual");
        app.sql("INSERT INTO cards (collection_id, number, created_at, updated_at) VALUES (1, '3', '', '')");

        assert!(run_restore(&app.state, None, "test", &file, true).unwrap().ok);
        assert_eq!(count(&app, "cards"), 2);

        let previous = list_dir(&app.dir.join("backups")).into_iter().find(|b| b.kind == "antes_restaurar").expect("copia previa");
        assert!(run_restore(&app.state, None, "test", Path::new(&previous.path), false).unwrap().ok);
        assert_eq!(count(&app, "cards"), 3);
    }

    #[test]
    fn una_copia_danada_no_toca_los_datos() {
        let (app, photo) = app_with_data();
        let file = backup(&app, "manual");
        let good = fs::read(&file).unwrap();
        app.sql("INSERT INTO cards (collection_id, number, created_at, updated_at) VALUES (1, '3', '', '')");

        let mut flipped = good.clone();
        let mid = good.len() / 2;
        flipped[mid] ^= 0xff;
        let cases = [flipped, good[..mid].to_vec(), b"no es un zip".to_vec()];
        for bytes in cases {
            fs::write(&file, bytes).unwrap();
            let r = run_restore(&app.state, None, "test", &file, false);
            assert!(!matches!(r, Ok(VerifyReport { ok: true, .. })));
            assert_eq!(count(&app, "cards"), 3);
            assert!(app.dir.join(&photo).is_file());
        }
    }

    #[test]
    fn una_copia_de_una_version_mas_nueva_se_rechaza() {
        let (app, _) = app_with_data();
        app.sql("PRAGMA user_version = 99");
        let file = backup(&app, "manual");
        app.sql(&format!("PRAGMA user_version = {}; DELETE FROM cards WHERE id = 2;", db::expected_schema_version()));

        assert!(!run_restore(&app.state, None, "test", &file, false).unwrap().ok);
        assert_eq!(count(&app, "cards"), 1);
    }

    #[test]
    fn una_copia_antigua_se_actualiza_al_restaurar() {
        let (old, _) = app_with_data();
        // Esquema 4: el anterior a las series (0005).
        let v4 = old.dir.join("v4.db");
        db::create_at_version(&v4, 4);
        *old.state.conn().unwrap() = Connection::open(&v4).unwrap();
        old.sql(
            "INSERT INTO publishers (id, name) VALUES (1, 'Panini');
             INSERT INTO collections (id, publisher_id, name, created_at) VALUES (1, 1, 'Antigua', '');
             INSERT INTO cards (collection_id, number, created_at, updated_at) VALUES (1, '7', '', '');",
        );
        let file = backup(&old, "manual");

        let (app, _) = app_with_data();
        assert!(run_restore(&app.state, None, "test", &file, false).unwrap().ok);
        assert_eq!(db::schema_version(&app.state.conn().unwrap()), db::expected_schema_version());
        assert_eq!(count(&app, "cards"), 1);
        assert_eq!(count(&app, "series"), 0);
    }

    #[test]
    fn la_limpieza_solo_borra_copias_automaticas() {
        let (app, _) = app_with_data();
        app.sql("INSERT INTO settings (key, value) VALUES ('backup.keep', '1')");
        backup(&app, "manual");
        backup(&app, "automatica");
        backup(&app, "automatica");

        let kinds: Vec<String> = list_dir(&app.dir.join("backups")).into_iter().map(|b| b.kind).collect();
        assert_eq!(kinds.iter().filter(|k| *k == "manual").count(), 1);
        assert_eq!(kinds.iter().filter(|k| *k == "automatica").count(), 1);
    }
}
