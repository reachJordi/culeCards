//! Resolución de la carpeta de datos (ARQUITECTURA §3).
//!
//! 1. Portable: si junto al ejecutable existe `portable.flag`, DATA_DIR = <carpeta del exe>\data.
//! 2. Instalada: `%APPDATA%\CuleCards\bootstrap.json` (`{ "dataDir": "…" }`);
//!    si no existe, DATA_DIR = `%APPDATA%\CuleCards`.

use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct AppPaths {
    pub data_dir: PathBuf,
    pub portable: bool,
}

const APP_FOLDER: &str = "CuleCards";

pub fn resolve() -> Result<AppPaths, String> {
    let exe = std::env::current_exe().map_err(|e| format!("No se pudo localizar el ejecutable: {e}"))?;
    let exe_dir = exe.parent().map(Path::to_path_buf).unwrap_or_default();

    let (data_dir, portable) = if exe_dir.join("portable.flag").is_file() {
        (exe_dir.join("data"), true)
    } else {
        let base = appdata_dir()?.join(APP_FOLDER);
        (read_bootstrap(&base).unwrap_or(base), false)
    };

    for sub in ["", "photos", "thumbs", "backups", "tmp"] {
        let p = if sub.is_empty() { data_dir.clone() } else { data_dir.join(sub) };
        fs::create_dir_all(&p)
            .map_err(|e| format!("No se pudo crear la carpeta de datos {}: {e}", p.display()))?;
    }

    Ok(AppPaths { data_dir, portable })
}

fn appdata_dir() -> Result<PathBuf, String> {
    std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .ok_or_else(|| "La variable de entorno APPDATA no está definida".to_string())
}

fn read_bootstrap(base: &Path) -> Option<PathBuf> {
    let text = fs::read_to_string(base.join("bootstrap.json")).ok()?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    let dir = v.get("dataDir")?.as_str()?.trim();
    if dir.is_empty() {
        None
    } else {
        Some(PathBuf::from(dir))
    }
}
