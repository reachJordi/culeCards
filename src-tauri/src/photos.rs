//! Fotografías (ARQUITECTURA §6): decodificación, orientación EXIF, reducción, WebP con pérdida,
//! nombre por SHA-256 del resultado y miniatura de 320 px de ancho.

use image::imageops::FilterType;
use image::{DynamicImage, ImageDecoder, ImageReader};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};

pub const THUMB_W: u32 = 320;
pub const THUMB_MAX_H: u32 = 640;
pub const THUMB_QUALITY: f32 = 80.0;
pub const MAX_INPUT_BYTES: u64 = 80 * 1024 * 1024;

pub struct Encoded {
    pub sha256: String,
    pub webp: Vec<u8>,
    pub thumb: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

pub fn rel_photo(sha: &str, ext: &str) -> PathBuf {
    PathBuf::from("photos").join(&sha[..2]).join(format!("{sha}.{ext}"))
}

pub fn rel_thumb(sha: &str) -> PathBuf {
    PathBuf::from("thumbs").join(&sha[..2]).join(format!("{sha}.webp"))
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn decode(path: &Path) -> Result<DynamicImage, String> {
    let reader = ImageReader::open(path)
        .map_err(|_| "No se pudo abrir el archivo".to_string())?
        .with_guessed_format()
        .map_err(|_| "No se pudo leer el archivo".to_string())?;
    let mut decoder = reader
        .into_decoder()
        .map_err(|_| "No es una imagen compatible o el archivo está dañado".to_string())?;
    let orientation = decoder.orientation().unwrap_or(image::metadata::Orientation::NoTransforms);
    let mut img = DynamicImage::from_decoder(decoder).map_err(|_| "La imagen está dañada o no es compatible".to_string())?;
    img.apply_orientation(orientation);
    Ok(img)
}

fn encode_webp(img: &DynamicImage, quality: f32) -> Result<Vec<u8>, String> {
    let normalized = if img.color().has_alpha() {
        DynamicImage::ImageRgba8(img.to_rgba8())
    } else {
        DynamicImage::ImageRgb8(img.to_rgb8())
    };
    let enc = webp::Encoder::from_image(&normalized).map_err(|e| format!("No se pudo codificar WebP: {e}"))?;
    Ok(enc.encode(quality.clamp(1.0, 100.0)).to_vec())
}

fn thumb_of(img: &DynamicImage) -> Result<Vec<u8>, String> {
    let t = if img.width() > THUMB_W || img.height() > THUMB_MAX_H {
        img.resize(THUMB_W, THUMB_MAX_H, FilterType::Triangle)
    } else {
        img.clone()
    };
    encode_webp(&t, THUMB_QUALITY)
}

/// Procesa un archivo de imagen del usuario. Trabajo pesado: llamar desde `spawn_blocking`.
pub fn encode_file(path: &Path, max_side: u32, quality: f32) -> Result<Encoded, String> {
    let meta = fs::metadata(path).map_err(|e| format!("No se encuentra el archivo {}: {e}", path.display()))?;
    if !meta.is_file() {
        return Err(format!("{} no es un archivo", path.display()));
    }
    if meta.len() > MAX_INPUT_BYTES {
        return Err("La imagen supera los 80 MB".into());
    }
    let mut img = decode(path)?;
    let max_side = max_side.clamp(400, 8000);
    if img.width().max(img.height()) > max_side {
        img = img.resize(max_side, max_side, FilterType::Lanczos3);
    }
    let webp = encode_webp(&img, quality)?;
    let thumb = thumb_of(&img)?;
    let sha256 = hex(&Sha256::digest(&webp));
    Ok(Encoded { sha256, webp, thumb, width: img.width(), height: img.height() })
}

/// Escribe de forma atómica (temporal + renombrado). Si el archivo ya existe no hace nada:
/// los archivos se nombran por su contenido y son inmutables.
pub fn write_once(path: &Path, bytes: &[u8]) -> Result<bool, String> {
    if path.is_file() {
        return Ok(false);
    }
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("No se pudo crear {}: {e}", dir.display()))?;
    }
    let tmp = path.with_extension("part");
    fs::write(&tmp, bytes).map_err(|e| format!("No se pudo escribir {}: {e}", tmp.display()))?;
    fs::rename(&tmp, path).map_err(|e| format!("No se pudo guardar {}: {e}", path.display()))?;
    Ok(true)
}

/// Regenera la miniatura a partir del original guardado.
pub fn rebuild_thumb(data_dir: &Path, sha: &str, ext: &str) -> Result<(), String> {
    let img = decode(&data_dir.join(rel_photo(sha, ext)))?;
    let bytes = thumb_of(&img)?;
    let path = data_dir.join(rel_thumb(sha));
    let _ = fs::remove_file(&path);
    write_once(&path, &bytes).map(|_| ())
}

pub fn remove_files(data_dir: &Path, sha: &str, ext: &str) {
    let _ = fs::remove_file(data_dir.join(rel_photo(sha, ext)));
    let _ = fs::remove_file(data_dir.join(rel_thumb(sha)));
}

pub fn dir_size(dir: &Path) -> u64 {
    let Ok(rd) = fs::read_dir(dir) else { return 0 };
    rd.flatten()
        .map(|e| match e.metadata() {
            Ok(m) if m.is_dir() => dir_size(&e.path()),
            Ok(m) => m.len(),
            Err(_) => 0,
        })
        .sum()
}
