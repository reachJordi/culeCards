//! Importación y exportación tabular (ARQUITECTURA §8).
//!
//! - Exportar: Excel (`rust_xlsxwriter`) con hojas cartas, ejemplares, transacciones y wantlist, o un
//!   CSV por hoja (UTF-8 con BOM, `;`, coma decimal) junto al archivo elegido.
//! - Importar cartas desde CSV o Excel/ODS (`csv`, `calamine`): vista previa con correspondencia de
//!   columnas → validación con detección de duplicados (colección + número + tipo) → una sola
//!   transacción al confirmar.

use super::cards::{insert_copy, resolve_player};
use super::custom::{display_map, list_fields, normalize, set_values, FieldDto};
use super::economy::CUR_VAL;
use super::market::{csv_write, eur};
use crate::db::{self, bool_word, err, log_history, now, today, AppError, R};
use crate::AppState;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use tauri::State;

const MAX_ROWS: usize = 100_000;

// ======================= Lectura de archivos =======================

struct Table {
    sheets: Vec<String>,
    sheet: String,
    headers: Vec<String>,
    /// Filas de datos con su número de fila en el archivo (1 = primera fila).
    rows: Vec<(usize, Vec<String>)>,
}

/// Windows-1252 para los CSV que no vienen en UTF-8 (Excel antiguo en español).
fn decode_text(bytes: &[u8]) -> String {
    let b = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    if let Ok(s) = std::str::from_utf8(b) {
        return s.to_string();
    }
    const HIGH: [char; 32] = [
        '€', '\u{81}', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\u{8d}', 'Ž', '\u{8f}', '\u{90}', '‘', '’', '“', '”', '•', '–',
        '—', '˜', '™', 'š', '›', 'œ', '\u{9d}', 'ž', 'Ÿ',
    ];
    b.iter()
        .map(|&c| if (0x80..0xA0).contains(&c) { HIGH[(c - 0x80) as usize] } else { c as char })
        .collect()
}

fn sniff_delimiter(text: &str) -> u8 {
    let first = text.lines().find(|l| !l.trim().is_empty()).unwrap_or("");
    let mut best = (b',', 0usize);
    for d in [b';', b',', b'\t', b'|'] {
        let mut n = 0;
        let mut quoted = false;
        for ch in first.bytes() {
            if ch == b'"' {
                quoted = !quoted;
            } else if ch == d && !quoted {
                n += 1;
            }
        }
        if n > best.1 {
            best = (d, n);
        }
    }
    best.0
}

fn cell_to_string(c: &calamine::Data) -> String {
    use calamine::Data;
    match c {
        Data::Empty | Data::Error(_) => String::new(),
        Data::String(s) => s.trim().to_string(),
        Data::Int(i) => i.to_string(),
        Data::Float(f) => {
            if f.fract() == 0.0 && f.abs() < 1e15 {
                format!("{}", *f as i64)
            } else {
                format!("{f}")
            }
        }
        Data::Bool(b) => if *b { "sí" } else { "no" }.into(),
        Data::DateTime(dt) => dt.as_datetime().map(|d| d.format("%Y-%m-%d").to_string()).unwrap_or_else(|| dt.to_string()),
        Data::DateTimeIso(s) | Data::DurationIso(s) => s.clone(),
    }
}

fn read_table(path: &Path, sheet: Option<&str>) -> R<Table> {
    let ext = path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let (sheets, sheet_name, raw): (Vec<String>, String, Vec<Vec<String>>) = match ext.as_str() {
        "csv" | "txt" | "tsv" => {
            let bytes = std::fs::read(path).map_err(|e| AppError::Msg(format!("No se pudo leer el archivo: {e}")))?;
            let text = decode_text(&bytes);
            let mut rdr = csv::ReaderBuilder::new()
                .delimiter(sniff_delimiter(&text))
                .has_headers(false)
                .flexible(true)
                .from_reader(text.as_bytes());
            let mut rows = vec![];
            for rec in rdr.records() {
                let rec = rec.map_err(|e| AppError::Msg(format!("CSV no válido: {e}")))?;
                rows.push(rec.iter().map(|s| s.trim().to_string()).collect());
                if rows.len() > MAX_ROWS + 1 {
                    return err(format!("El archivo tiene más de {MAX_ROWS} filas"));
                }
            }
            (vec![], String::new(), rows)
        }
        "xlsx" | "xlsm" | "xlsb" | "xls" | "ods" => {
            use calamine::Reader;
            let mut wb = calamine::open_workbook_auto(path).map_err(|e| AppError::Msg(format!("No se pudo abrir la hoja de cálculo: {e}")))?;
            let names = wb.sheet_names().to_vec();
            if names.is_empty() {
                return err("La hoja de cálculo no tiene hojas");
            }
            let name = match sheet {
                Some(s) if names.iter().any(|n| n == s) => s.to_string(),
                _ => names[0].clone(),
            };
            let range = wb.worksheet_range(&name).map_err(|e| AppError::Msg(format!("No se pudo leer la hoja «{name}»: {e}")))?;
            if range.height() > MAX_ROWS + 1 {
                return err(format!("La hoja tiene más de {MAX_ROWS} filas"));
            }
            let rows = range.rows().map(|r| r.iter().map(cell_to_string).collect()).collect();
            (names, name, rows)
        }
        _ => return err("Formato no admitido: usa CSV, Excel (.xlsx, .xls) u OpenDocument (.ods)"),
    };
    let mut numbered = raw.into_iter().enumerate().map(|(i, r)| (i + 1, r)).filter(|(_, r)| r.iter().any(|c| !c.is_empty()));
    let Some((_, header_row)) = numbered.next() else { return err("El archivo está vacío") };
    let headers: Vec<String> = header_row
        .iter()
        .enumerate()
        .map(|(i, h)| if h.trim().is_empty() { format!("Columna {}", i + 1) } else { h.trim().to_string() })
        .collect();
    let rows: Vec<(usize, Vec<String>)> = numbered.collect();
    if rows.len() > MAX_ROWS {
        return err(format!("El archivo tiene más de {MAX_ROWS} filas"));
    }
    Ok(Table { sheets, sheet: sheet_name, headers, rows })
}

// ======================= Correspondencia de columnas =======================

struct Target {
    key: &'static str,
    label: &'static str,
    required: bool,
    synonyms: &'static [&'static str],
}

const TARGETS: &[Target] = &[
    Target { key: "coleccion", label: "Colección", required: true, synonyms: &["coleccion", "collection", "album", "set", "serie"] },
    Target { key: "temporada", label: "Temporada", required: false, synonyms: &["temporada", "season", "ano", "year", "edicion"] },
    Target { key: "editorial", label: "Editorial", required: false, synonyms: &["editorial", "publisher", "marca", "fabricante", "brand"] },
    Target { key: "numero", label: "Número", required: true, synonyms: &["numero", "num", "n", "no", "number", "dorsal", "nro", "ncarta"] },
    Target { key: "tipo", label: "Tipo", required: false, synonyms: &["tipo", "type", "variante", "rareza", "categoria"] },
    Target { key: "jugador", label: "Jugador", required: false, synonyms: &["jugador", "player", "nombre", "futbolista", "name"] },
    Target { key: "titulo", label: "Título", required: false, synonyms: &["titulo", "title", "descripcion", "description"] },
    Target { key: "notas", label: "Notas", required: false, synonyms: &["notas", "notes", "observaciones", "comentarios", "nota"] },
    Target {
        key: "ejemplares",
        label: "Ejemplares (cuántos tienes)",
        required: false,
        synonyms: &["ejemplares", "cantidad", "copias", "unidades", "tengo", "qty", "count", "quantity", "lotengo"],
    },
    Target { key: "estado", label: "Estado", required: false, synonyms: &["estado", "condicion", "condition"] },
    Target { key: "ubicacion", label: "Ubicación", required: false, synonyms: &["ubicacion", "location", "archivador", "lugar", "sitio"] },
    Target { key: "coste", label: "Coste por ejemplar (€)", required: false, synonyms: &["coste", "costo", "cost", "preciocompra", "pagado", "precio", "coste€"] },
    Target { key: "valor", label: "Valor actual (€)", required: false, synonyms: &["valor", "value", "valoracion", "valoractual", "precioactual", "valor€"] },
];

fn norm(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .map(|c| match c {
            'á' | 'à' | 'ä' | 'â' => 'a',
            'é' | 'è' | 'ë' | 'ê' => 'e',
            'í' | 'ì' | 'ï' | 'î' => 'i',
            'ó' | 'ò' | 'ö' | 'ô' | 'º' => 'o',
            'ú' | 'ù' | 'ü' | 'û' => 'u',
            'ñ' => 'n',
            'ç' => 'c',
            c => c,
        })
        .filter(|c| c.is_ascii_alphanumeric())
        .collect()
}

fn suggest(headers: &[String], fields: &[FieldDto]) -> HashMap<String, usize> {
    let mut map = HashMap::new();
    for (i, h) in headers.iter().enumerate() {
        let n = norm(h);
        if n.is_empty() {
            continue;
        }
        let hit = TARGETS
            .iter()
            .find(|t| !map.contains_key(t.key) && (t.synonyms.contains(&n.as_str()) || norm(t.label) == n))
            .map(|t| t.key.to_string())
            .or_else(|| {
                fields
                    .iter()
                    .find(|f| norm(&f.name) == n)
                    .map(|f| format!("custom:{}", f.id))
                    .filter(|k| !map.contains_key(k))
            });
        if let Some(k) = hit {
            map.insert(k, i);
        }
    }
    map
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetDto {
    key: String,
    label: String,
    required: bool,
}

fn targets(fields: &[FieldDto]) -> Vec<TargetDto> {
    let mut t: Vec<TargetDto> = TARGETS.iter().map(|t| TargetDto { key: t.key.into(), label: t.label.into(), required: t.required }).collect();
    t.extend(fields.iter().map(|f| TargetDto { key: format!("custom:{}", f.id), label: format!("{} (característica)", f.name), required: false }));
    t
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewDto {
    file: String,
    sheets: Vec<String>,
    sheet: String,
    headers: Vec<String>,
    sample: Vec<Vec<String>>,
    total_rows: usize,
    mapping: HashMap<String, usize>,
    targets: Vec<TargetDto>,
}

#[tauri::command]
pub async fn import_preview(state: State<'_, AppState>, path: String, sheet: Option<String>) -> R<PreviewDto> {
    let p = PathBuf::from(&path);
    let table = tauri::async_runtime::spawn_blocking(move || read_table(&p, sheet.as_deref()))
        .await
        .map_err(|e| AppError::Msg(e.to_string()))??;
    let fields = {
        let conn = state.conn()?;
        list_fields(&conn, Some("card"))?
    };
    Ok(PreviewDto {
        file: Path::new(&path).file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default(),
        mapping: suggest(&table.headers, &fields),
        targets: targets(&fields),
        sample: table.rows.iter().take(8).map(|(_, r)| r.clone()).collect(),
        total_rows: table.rows.len(),
        sheets: table.sheets,
        sheet: table.sheet,
        headers: table.headers,
    })
}

// ======================= Validación =======================

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ImportOptions {
    /// skip | update
    on_duplicate: String,
}

struct Parsed {
    collection: String,
    season: Option<String>,
    publisher: Option<String>,
    number: String,
    card_type: String,
    player: Option<String>,
    title: Option<String>,
    notes: Option<String>,
    copies: Option<i64>,
    condition: String,
    location: Option<String>,
    cost: Option<i64>,
    value: Option<i64>,
    custom: Vec<(i64, Option<String>)>,
}

impl Parsed {
    fn key(&self) -> (String, String, String, String) {
        (self.collection.to_lowercase(), self.season.clone().unwrap_or_default().to_lowercase(), self.number.clone(), self.card_type.to_lowercase())
    }
    fn label(&self) -> String {
        let season = self.season.as_deref().map(|s| format!(" {s}")).unwrap_or_default();
        format!("{}{season} · Nº {} · {}", self.collection, self.number, self.card_type)
    }
    fn name(&self) -> String {
        self.player.clone().or_else(|| self.title.clone()).unwrap_or_default()
    }
}

/// «12,50», «12.50», «1.234,56 €» → céntimos.
fn parse_money(s: &str) -> Result<Option<i64>, ()> {
    let t: String = s.chars().filter(|c| !c.is_whitespace() && *c != '€').collect();
    if t.is_empty() {
        return Ok(None);
    }
    let t = if t.contains(',') {
        t.replace('.', "").replace(',', ".")
    } else if t.matches('.').count() == 1 && t.split('.').nth(1).map(|d| d.len() == 3).unwrap_or(false) && !t.starts_with("0.") {
        t.replace('.', "") // «1.234» = mil doscientos treinta y cuatro
    } else {
        t
    };
    match t.parse::<f64>() {
        Ok(v) if v.is_finite() && v >= 0.0 && v < 1e8 => Ok(Some((v * 100.0).round() as i64)),
        _ => Err(()),
    }
}

fn parse_condition(s: &str) -> Option<&'static str> {
    match norm(s).as_str() {
        "" | "perfecta" | "perfecto" | "mint" | "nueva" | "nuevo" | "nm" | "excelente" => Some("Perfecta"),
        "buena" | "bueno" | "good" | "bien" | "usada" => Some("Buena"),
        "condefectos" | "defectos" | "defectuosa" | "danada" | "mala" | "regular" | "poor" | "deteriorada" => Some("Con defectos"),
        _ => None,
    }
}

fn parse_row(row: &[String], mapping: &HashMap<String, usize>, fields: &[FieldDto]) -> Result<Parsed, Vec<String>> {
    let get = |k: &str| -> String { mapping.get(k).and_then(|i| row.get(*i)).map(|s| s.trim().to_string()).unwrap_or_default() };
    let opt = |k: &str| -> Option<String> { Some(get(k)).filter(|s| !s.is_empty()) };
    let mut errors = vec![];
    let collection = get("coleccion");
    if collection.is_empty() {
        errors.push("Falta la colección".into());
    }
    let number = get("numero");
    if number.is_empty() {
        errors.push("Falta el número".into());
    }
    let player = opt("jugador");
    let title = opt("titulo");
    if player.is_none() && title.is_none() && errors.is_empty() {
        // Sin jugador ni título la carta se identifica por su número.
    }
    let copies = match opt("ejemplares") {
        None => None,
        Some(v) => match v.replace(',', ".").parse::<f64>() {
            Ok(n) if n >= 0.0 && n.fract() == 0.0 && n <= 999.0 => Some(n as i64),
            Ok(_) => {
                errors.push(format!("Ejemplares: «{v}» debe ser un número entero entre 0 y 999"));
                None
            }
            Err(_) => match bool_word(&v) {
                Some(b) => Some(b as i64),
                None => {
                    errors.push(format!("Ejemplares: «{v}» no es un número"));
                    None
                }
            },
        },
    };
    let condition = match parse_condition(&get("estado")) {
        Some(c) => c.to_string(),
        None => {
            errors.push(format!("Estado: «{}» no es Perfecta, Buena ni Con defectos", get("estado")));
            "Perfecta".into()
        }
    };
    let cost = parse_money(&get("coste")).unwrap_or_else(|_| {
        errors.push(format!("Coste: «{}» no es un importe válido", get("coste")));
        None
    });
    let value = parse_money(&get("valor")).unwrap_or_else(|_| {
        errors.push(format!("Valor: «{}» no es un importe válido", get("valor")));
        None
    });
    let mut custom = vec![];
    for f in fields {
        let k = format!("custom:{}", f.id);
        if mapping.contains_key(&k) {
            match normalize(f, &get(&k)) {
                Ok(v) => custom.push((f.id, v)),
                Err(e) => errors.push(e),
            }
        }
    }
    for (k, max) in [("coleccion", 120), ("numero", 20), ("tipo", 60), ("jugador", 120), ("titulo", 200), ("notas", 2000)] {
        if get(k).chars().count() > max {
            errors.push(format!("{k}: texto demasiado largo"));
        }
    }
    if !errors.is_empty() {
        return Err(errors);
    }
    Ok(Parsed {
        collection,
        season: opt("temporada"),
        publisher: opt("editorial"),
        number,
        card_type: opt("tipo").unwrap_or_else(|| "Base".into()),
        player,
        title,
        notes: opt("notas"),
        copies,
        condition,
        location: opt("ubicacion"),
        cost,
        value,
        custom,
    })
}

fn find_collection(conn: &Connection, name: &str, season: Option<&str>, publisher: Option<&str>) -> R<Option<i64>> {
    Ok(conn
        .query_row(
            "SELECT co.id FROM collections co JOIN publishers p ON p.id = co.publisher_id
             WHERE co.name = ?1 COLLATE NOCASE AND COALESCE(co.season, '') = COALESCE(?2, '') COLLATE NOCASE
             ORDER BY (p.name = ?3 COLLATE NOCASE) DESC, co.id LIMIT 1",
            params![name, season, publisher],
            |r| r.get(0),
        )
        .optional()?)
}

fn find_card(conn: &Connection, collection_id: i64, number: &str, card_type: &str) -> R<Option<i64>> {
    Ok(conn
        .query_row(
            "SELECT id FROM cards WHERE collection_id = ?1 AND number = ?2 AND card_type = ?3 COLLATE NOCASE ORDER BY id LIMIT 1",
            params![collection_id, number, card_type],
            |r| r.get(0),
        )
        .optional()?)
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RowReport {
    line: usize,
    /// nueva | existente | repetida | error
    status: String,
    label: String,
    name: String,
    copies: Option<i64>,
    messages: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidateDto {
    total: usize,
    new_cards: usize,
    existing: usize,
    repeated: usize,
    errors: usize,
    copies: i64,
    new_collections: Vec<String>,
    rows: Vec<RowReport>,
}

struct Plan {
    rows: Vec<(usize, Result<Parsed, Vec<String>>, String)>,
}

/// Interpreta y clasifica todas las filas (sin escribir nada).
fn plan(conn: &Connection, table: Table, mapping: &HashMap<String, usize>, fields: &[FieldDto]) -> R<Plan> {
    for k in ["coleccion", "numero"] {
        if !mapping.contains_key(k) {
            return err(format!("Indica qué columna contiene «{}»", TARGETS.iter().find(|t| t.key == k).map(|t| t.label).unwrap_or(k)));
        }
    }
    if mapping.values().any(|i| *i >= table.headers.len()) {
        return err("La correspondencia de columnas no es válida");
    }
    let mut seen = HashSet::new();
    let mut coll_cache: HashMap<(String, String), Option<i64>> = HashMap::new();
    let mut rows = vec![];
    for (line, raw) in table.rows {
        let parsed = parse_row(&raw, mapping, fields);
        let status = match &parsed {
            Err(_) => "error".to_string(),
            Ok(p) => {
                if !seen.insert(p.key()) {
                    "repetida".into()
                } else {
                    let ck = (p.collection.to_lowercase(), p.season.clone().unwrap_or_default().to_lowercase());
                    let coll = match coll_cache.get(&ck) {
                        Some(c) => *c,
                        None => {
                            let c = find_collection(conn, &p.collection, p.season.as_deref(), p.publisher.as_deref())?;
                            coll_cache.insert(ck, c);
                            c
                        }
                    };
                    match coll {
                        Some(cid) if find_card(conn, cid, &p.number, &p.card_type)?.is_some() => "existente".into(),
                        _ => "nueva".into(),
                    }
                }
            }
        };
        rows.push((line, parsed, status));
    }
    Ok(Plan { rows })
}

fn summarize(conn: &Connection, plan: &Plan) -> R<ValidateDto> {
    let mut d = ValidateDto { total: plan.rows.len(), new_cards: 0, existing: 0, repeated: 0, errors: 0, copies: 0, new_collections: vec![], rows: vec![] };
    let mut new_cols = HashSet::new();
    for (line, parsed, status) in &plan.rows {
        match status.as_str() {
            "nueva" => d.new_cards += 1,
            "existente" => d.existing += 1,
            "repetida" => d.repeated += 1,
            _ => d.errors += 1,
        }
        let (label, name, copies, messages) = match parsed {
            Ok(p) => {
                if status == "nueva" && find_collection(conn, &p.collection, p.season.as_deref(), p.publisher.as_deref())?.is_none() {
                    let c = format!("{}{}", p.collection, p.season.as_deref().map(|s| format!(" {s}")).unwrap_or_default());
                    if new_cols.insert(c.to_lowercase()) {
                        d.new_collections.push(c);
                    }
                }
                if status == "nueva" {
                    d.copies += p.copies.unwrap_or(0);
                }
                let msg = match status.as_str() {
                    "repetida" => vec!["Repetida en el archivo: se usa solo la primera aparición".to_string()],
                    _ => vec![],
                };
                (p.label(), p.name(), p.copies, msg)
            }
            Err(e) => (String::new(), String::new(), None, e.clone()),
        };
        if d.rows.len() < 2000 {
            d.rows.push(RowReport { line: *line, status: status.clone(), label, name, copies, messages });
        }
    }
    Ok(d)
}

fn load(state: &AppState, path: &str, sheet: Option<String>) -> R<(Table, Vec<FieldDto>)> {
    let table = read_table(Path::new(path), sheet.as_deref())?;
    let conn = state.conn()?;
    Ok((table, list_fields(&conn, Some("card"))?))
}

#[tauri::command]
pub async fn import_validate(state: State<'_, AppState>, path: String, sheet: Option<String>, mapping: HashMap<String, usize>) -> R<ValidateDto> {
    let (table, fields) = load(&state, &path, sheet)?;
    let conn = state.conn()?;
    let p = plan(&conn, table, &mapping, &fields)?;
    summarize(&conn, &p)
}

// ======================= Importar =======================

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    created: usize,
    updated: usize,
    skipped: usize,
    errors: usize,
    copies: usize,
    collections_created: usize,
    players_created: i64,
    valuations: usize,
    purchases: usize,
}

fn publisher_id(conn: &Connection, name: Option<&str>) -> R<i64> {
    let name = name.map(str::trim).filter(|n| !n.is_empty()).unwrap_or("Sin editorial");
    if let Some(id) = conn.query_row("SELECT id FROM publishers WHERE name = ?1 COLLATE NOCASE", [name], |r| r.get(0)).optional()? {
        return Ok(id);
    }
    conn.execute("INSERT INTO publishers (name) VALUES (?1)", [name])?;
    Ok(conn.last_insert_rowid())
}

#[tauri::command]
pub async fn import_commit(
    state: State<'_, AppState>,
    path: String,
    sheet: Option<String>,
    mapping: HashMap<String, usize>,
    options: ImportOptions,
) -> R<ImportResult> {
    run_import(&state, path, sheet, mapping, options)
}

fn run_import(state: &AppState, path: String, sheet: Option<String>, mapping: HashMap<String, usize>, options: ImportOptions) -> R<ImportResult> {
    let update = match options.on_duplicate.as_str() {
        "skip" => false,
        "update" => true,
        _ => return err("Opción de duplicados no válida"),
    };
    let (table, fields) = load(state, &path, sheet)?;
    let file = Path::new(&path).file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default();
    let mut conn = state.conn()?;
    let p = plan(&conn, table, &mapping, &fields)?;
    let players_before: i64 = conn.query_row("SELECT COUNT(*) FROM players", [], |r| r.get(0))?;
    let tx = conn.transaction()?;
    let mut res = ImportResult::default();
    let mut colls: HashMap<(String, String), i64> = HashMap::new();
    let ts = now();
    let day = today();
    for (_, parsed, status) in p.rows {
        let row = match (parsed, status.as_str()) {
            (Err(_), _) => {
                res.errors += 1;
                continue;
            }
            (Ok(_), "repetida") => {
                res.skipped += 1;
                continue;
            }
            (Ok(_), "existente") if !update => {
                res.skipped += 1;
                continue;
            }
            (Ok(r), _) => r,
        };
        // Colección (y editorial) existentes o nuevas.
        let ck = (row.collection.to_lowercase(), row.season.clone().unwrap_or_default().to_lowercase());
        let collection_id = match colls.get(&ck) {
            Some(id) => *id,
            None => {
                let id = match find_collection(&tx, &row.collection, row.season.as_deref(), row.publisher.as_deref())? {
                    Some(id) => id,
                    None => {
                        let pid = publisher_id(&tx, row.publisher.as_deref())?;
                        tx.execute(
                            "INSERT INTO collections (publisher_id, name, season, created_at) VALUES (?1, ?2, ?3, ?4)",
                            params![pid, row.collection, row.season, ts],
                        )?;
                        res.collections_created += 1;
                        tx.last_insert_rowid()
                    }
                };
                colls.insert(ck, id);
                id
            }
        };
        let player_id = resolve_player(&tx, row.player.clone())?;
        let existing = find_card(&tx, collection_id, &row.number, &row.card_type)?;
        let (card_id, to_add) = match existing {
            Some(id) => {
                tx.execute(
                    "UPDATE cards SET player_id = COALESCE(?1, player_id), title = COALESCE(?2, title), notes = COALESCE(?3, notes),
                       updated_at = ?4 WHERE id = ?5",
                    params![player_id, row.title, row.notes, ts, id],
                )?;
                // En las cartas que ya existen, «Ejemplares» es cuántos tienes: se añaden los que falten.
                let active: i64 = tx.query_row("SELECT COUNT(*) FROM copies WHERE card_id = ?1 AND disposed_at IS NULL", [id], |r| r.get(0))?;
                log_history(&tx, "card", Some(id), "updated", &format!("Datos actualizados por importación ({file})"))?;
                res.updated += 1;
                (id, (row.copies.unwrap_or(0) - active).max(0))
            }
            None => {
                tx.execute(
                    "INSERT INTO cards (collection_id, player_id, number, number_sort, title, card_type, notes, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
                    params![collection_id, player_id, row.number, db::number_sort(&row.number), row.title, row.card_type, row.notes, ts],
                )?;
                let id = tx.last_insert_rowid();
                log_history(&tx, "card", Some(id), "created", &format!("Carta Nº {} añadida al catálogo (importación)", row.number))?;
                res.created += 1;
                (id, row.copies.unwrap_or(0))
            }
        };
        let mut new_copies = vec![];
        for _ in 0..to_add {
            new_copies.push(insert_copy(&tx, card_id, row.condition.clone(), row.location.clone(), "coleccion".into(), None, None, None, " · importación")?);
        }
        res.copies += new_copies.len();
        if let (Some(cost), false) = (row.cost, new_copies.is_empty()) {
            let label: String = tx.query_row(
                "SELECT COALESCE(p.name, c.title, 'Carta') || ' · ' || c.card_type FROM cards c LEFT JOIN players p ON p.id = c.player_id WHERE c.id = ?1",
                [card_id],
                |r| r.get(0),
            )?;
            let total = cost * new_copies.len() as i64;
            tx.execute(
                "INSERT INTO transactions (kind, occurred_at, counterparty, concept, amount_cents, notes, created_at)
                 VALUES ('compra', ?1, NULL, ?2, ?3, ?4, ?5)",
                params![day, label, -total, format!("Importado de {file}"), ts],
            )?;
            let tx_id = tx.last_insert_rowid();
            for c in &new_copies {
                tx.execute(
                    "INSERT INTO transaction_items (transaction_id, copy_id, direction, amount_cents) VALUES (?1, ?2, 'in', ?3)",
                    params![tx_id, c, cost],
                )?;
            }
            res.purchases += 1;
        }
        if let Some(v) = row.value {
            let current: Option<i64> = tx
                .query_row(&format!("WITH {CUR_VAL} SELECT value_cents FROM cur_val WHERE card_id = ?1"), [card_id], |r| r.get(0))
                .optional()?;
            if current != Some(v) {
                tx.execute(
                    "INSERT INTO valuations (card_id, value_cents, source, valued_at) VALUES (?1, ?2, 'Importación', ?3)",
                    params![card_id, v, day],
                )?;
                res.valuations += 1;
            }
        }
        if !row.custom.is_empty() {
            set_values(&tx, "card", card_id, &row.custom)?;
        }
        db::reindex_card(&tx, card_id)?;
    }
    let players_after: i64 = tx.query_row("SELECT COUNT(*) FROM players", [], |r| r.get(0))?;
    res.players_created = players_after - players_before;
    log_history(
        &tx,
        "system",
        None,
        "import",
        &format!(
            "Importación desde {file}: {} cartas nuevas, {} actualizadas, {} ejemplares",
            res.created, res.updated, res.copies
        ),
    )?;
    tx.commit()?;
    Ok(res)
}

// ======================= Exportar =======================

enum Cell {
    Text(String),
    Int(i64),
    Money(Option<i64>),
    Empty,
}

struct Sheet {
    name: &'static str,
    headers: Vec<String>,
    rows: Vec<Vec<Cell>>,
}

fn t(s: Option<String>) -> Cell {
    match s {
        Some(v) if !v.is_empty() => Cell::Text(v),
        _ => Cell::Empty,
    }
}

const DEST: [(&str, &str); 4] = [("coleccion", "En colección"), ("venta", "En venta"), ("cambio", "Para cambio"), ("reservada", "Reservada")];
const KIND: [(&str, &str); 3] = [("compra", "Compra"), ("venta", "Venta"), ("cambio", "Cambio")];

fn label_of(table: &[(&str, &str)], k: &str) -> String {
    table.iter().find(|(a, _)| *a == k).map(|(_, b)| b.to_string()).unwrap_or_else(|| k.to_string())
}

fn build_sheets(conn: &Connection) -> R<Vec<Sheet>> {
    let card_fields = list_fields(conn, Some("card"))?;
    let copy_fields = list_fields(conn, Some("copy"))?;
    let card_vals = display_map(conn, "card")?;
    let copy_vals = display_map(conn, "copy")?;

    // --- cartas ---
    let mut headers: Vec<String> = [
        "ID", "Colección", "Temporada", "Editorial", "Número", "Tipo", "Jugador", "Título", "Posición", "Notas", "Ejemplares", "Valor actual (€)",
        "En wantlist", "Añadida",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    headers.extend(card_fields.iter().map(|f| f.name.clone()));
    let mut st = conn.prepare(&format!(
        "WITH {CUR_VAL}
         SELECT c.id, co.name, co.season, pu.name, c.number, c.card_type, p.name, c.title, p.position, c.notes,
                (SELECT COUNT(*) FROM copies cp WHERE cp.card_id = c.id AND cp.disposed_at IS NULL),
                v.value_cents, EXISTS (SELECT 1 FROM wantlist w WHERE w.card_id = c.id), substr(c.created_at, 1, 10)
         FROM cards c JOIN collections co ON co.id = c.collection_id JOIN publishers pu ON pu.id = co.publisher_id
         LEFT JOIN players p ON p.id = c.player_id LEFT JOIN cur_val v ON v.card_id = c.id
         ORDER BY co.name, co.season, COALESCE(c.number_sort, 1000000000), c.number, c.id"
    ))?;
    let mut rows = vec![];
    let mut q = st.query([])?;
    while let Some(r) = q.next()? {
        let id: i64 = r.get(0)?;
        let mut row = vec![
            Cell::Int(id),
            Cell::Text(r.get(1)?),
            t(r.get(2)?),
            Cell::Text(r.get(3)?),
            Cell::Text(r.get(4)?),
            Cell::Text(r.get(5)?),
            t(r.get(6)?),
            t(r.get(7)?),
            t(r.get(8)?),
            t(r.get(9)?),
            Cell::Int(r.get(10)?),
            Cell::Money(r.get(11)?),
            Cell::Text(if r.get::<_, bool>(12)? { "Sí".into() } else { "No".into() }),
            Cell::Text(r.get(13)?),
        ];
        row.extend(card_fields.iter().map(|f| t(card_vals.get(&(id, f.id)).cloned())));
        rows.push(row);
    }
    drop(q);
    let mut sheets = vec![Sheet { name: "cartas", headers, rows }];

    // --- ejemplares ---
    let mut headers: Vec<String> = [
        "ID ejemplar", "ID carta", "Colección", "Temporada", "Número", "Tipo", "Carta", "Estado", "Ubicación", "Destino", "Precio pedido (€)", "Adquisición",
        "Baja", "Coste (€)", "Notas",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    headers.extend(copy_fields.iter().map(|f| f.name.clone()));
    let mut st = conn.prepare(
        "SELECT cp.id, c.id, co.name, co.season, c.number, c.card_type, COALESCE(p.name, c.title, ''), cp.condition, cp.location,
                cp.destination, cp.asking_price_cents, cp.acquired_at, substr(cp.disposed_at, 1, 10),
                (SELECT ti.amount_cents FROM transaction_items ti WHERE ti.copy_id = cp.id AND ti.direction = 'in' ORDER BY ti.id DESC LIMIT 1),
                cp.notes
         FROM copies cp JOIN cards c ON c.id = cp.card_id JOIN collections co ON co.id = c.collection_id LEFT JOIN players p ON p.id = c.player_id
         ORDER BY co.name, co.season, COALESCE(c.number_sort, 1000000000), c.number, cp.id",
    )?;
    let mut rows = vec![];
    let mut q = st.query([])?;
    while let Some(r) = q.next()? {
        let id: i64 = r.get(0)?;
        let dest: String = r.get(9)?;
        let mut row = vec![
            Cell::Int(id),
            Cell::Int(r.get(1)?),
            Cell::Text(r.get(2)?),
            t(r.get(3)?),
            Cell::Text(r.get(4)?),
            Cell::Text(r.get(5)?),
            Cell::Text(r.get(6)?),
            Cell::Text(r.get(7)?),
            t(r.get(8)?),
            Cell::Text(label_of(&DEST, &dest)),
            Cell::Money(r.get(10)?),
            t(r.get(11)?),
            t(r.get(12)?),
            Cell::Money(r.get(13)?),
            t(r.get(14)?),
        ];
        row.extend(copy_fields.iter().map(|f| t(copy_vals.get(&(id, f.id)).cloned())));
        rows.push(row);
    }
    drop(q);
    sheets.push(Sheet { name: "ejemplares", headers, rows });

    // --- transacciones ---
    let headers = ["Fecha", "Tipo", "Concepto", "Contraparte", "Entran", "Salen", "Importe (€)", "Notas"].iter().map(|s| s.to_string()).collect();
    let mut st = conn.prepare(
        "SELECT t.occurred_at, t.kind, t.concept, t.counterparty,
                (SELECT COUNT(*) FROM transaction_items i WHERE i.transaction_id = t.id AND i.direction = 'in'),
                (SELECT COUNT(*) FROM transaction_items i WHERE i.transaction_id = t.id AND i.direction = 'out'),
                t.amount_cents, t.notes
         FROM transactions t ORDER BY t.occurred_at, t.id",
    )?;
    let mut rows = vec![];
    let mut q = st.query([])?;
    while let Some(r) = q.next()? {
        let kind: String = r.get(1)?;
        let amount: i64 = r.get(6)?;
        rows.push(vec![
            Cell::Text(r.get(0)?),
            Cell::Text(label_of(&KIND, &kind)),
            t(r.get(2)?),
            t(r.get(3)?),
            Cell::Int(r.get(4)?),
            Cell::Int(r.get(5)?),
            Cell::Money(Some(amount)),
            t(r.get(7)?),
        ]);
    }
    drop(q);
    sheets.push(Sheet { name: "transacciones", headers, rows });

    // --- wantlist ---
    let headers = ["Colección", "Temporada", "Número", "Tipo", "Carta", "Prioridad", "Pago máx. (€)", "Último visto (€)", "Notas", "Añadida"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    let mut st = conn.prepare(
        "SELECT co.name, co.season, c.number, c.card_type, COALESCE(p.name, c.title, ''), w.priority, w.max_price_cents, w.last_seen_cents, w.notes,
                substr(w.added_at, 1, 10)
         FROM wantlist w JOIN cards c ON c.id = w.card_id JOIN collections co ON co.id = c.collection_id LEFT JOIN players p ON p.id = c.player_id
         ORDER BY w.priority, co.name, COALESCE(c.number_sort, 1000000000), c.id",
    )?;
    let mut rows = vec![];
    let mut q = st.query([])?;
    while let Some(r) = q.next()? {
        let pr: i64 = r.get(5)?;
        rows.push(vec![
            Cell::Text(r.get(0)?),
            t(r.get(1)?),
            Cell::Text(r.get(2)?),
            Cell::Text(r.get(3)?),
            Cell::Text(r.get(4)?),
            Cell::Text(["Alta", "Media", "Baja"].get((pr - 1).clamp(0, 2) as usize).unwrap_or(&"Media").to_string()),
            Cell::Money(r.get(6)?),
            Cell::Money(r.get(7)?),
            t(r.get(8)?),
            Cell::Text(r.get(9)?),
        ]);
    }
    drop(q);
    sheets.push(Sheet { name: "wantlist", headers, rows });
    Ok(sheets)
}

fn write_xlsx(path: &Path, sheets: &[Sheet]) -> R<()> {
    use rust_xlsxwriter::{Format, FormatBorder, Workbook};
    let x = |e: rust_xlsxwriter::XlsxError| AppError::Msg(format!("No se pudo crear el Excel: {e}"));
    let mut wb = Workbook::new();
    let head = Format::new().set_bold().set_background_color("1E2848").set_font_color("FFFFFF").set_border_bottom(FormatBorder::Thin);
    let money = Format::new().set_num_format("#,##0.00 \"€\"");
    for s in sheets {
        let ws = wb.add_worksheet();
        ws.set_name(s.name).map_err(x)?;
        for (c, h) in s.headers.iter().enumerate() {
            ws.write_string_with_format(0, c as u16, h, &head).map_err(x)?;
        }
        for (i, row) in s.rows.iter().enumerate() {
            let r = i as u32 + 1;
            for (c, cell) in row.iter().enumerate() {
                let c = c as u16;
                match cell {
                    Cell::Text(v) => {
                        ws.write_string(r, c, v).map_err(x)?;
                    }
                    Cell::Int(v) => {
                        ws.write_number(r, c, *v as f64).map_err(x)?;
                    }
                    Cell::Money(Some(v)) => {
                        ws.write_number_with_format(r, c, *v as f64 / 100.0, &money).map_err(x)?;
                    }
                    Cell::Money(None) | Cell::Empty => {}
                }
            }
        }
        ws.set_freeze_panes(1, 0).map_err(x)?;
        if !s.headers.is_empty() {
            ws.autofilter(0, 0, s.rows.len() as u32, s.headers.len() as u16 - 1).map_err(x)?;
        }
        // Ancho por columna según el contenido (limitado), sin recorrer todo con autofit.
        for c in 0..s.headers.len() {
            let mut w = s.headers[c].chars().count();
            for row in s.rows.iter().take(500) {
                let l = match &row[c] {
                    Cell::Text(v) => v.chars().count(),
                    Cell::Int(v) => v.to_string().len(),
                    Cell::Money(_) => 10,
                    Cell::Empty => 0,
                };
                w = w.max(l);
            }
            ws.set_column_width(c as u16, (w.min(48) + 2) as f64).map_err(x)?;
        }
    }
    wb.save(path).map_err(x)?;
    Ok(())
}

fn cell_csv(c: &Cell) -> String {
    match c {
        Cell::Text(v) => v.clone(),
        Cell::Int(v) => v.to_string(),
        Cell::Money(v) => eur(*v),
        Cell::Empty => String::new(),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    files: Vec<String>,
    cards: usize,
    copies: usize,
    transactions: usize,
    wantlist: usize,
}

#[tauri::command]
pub async fn export_tabular(state: State<'_, AppState>, path: String) -> R<ExportResult> {
    let p = PathBuf::from(path.trim());
    if !p.is_absolute() {
        return err("Ruta de destino no válida");
    }
    let sheets = {
        let conn = state.conn()?;
        build_sheets(&conn)?
    };
    let counts = (sheets[0].rows.len(), sheets[1].rows.len(), sheets[2].rows.len(), sheets[3].rows.len());
    let ext = p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    let files = tauri::async_runtime::spawn_blocking(move || -> R<Vec<String>> {
        if ext == "csv" {
            let stem = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "culecards".into());
            let dir = p.parent().map(Path::to_path_buf).unwrap_or_default();
            let mut out = vec![];
            for s in &sheets {
                let f = dir.join(format!("{stem}-{}.csv", s.name));
                let headers: Vec<&str> = s.headers.iter().map(|h| h.as_str()).collect();
                csv_write(&f.to_string_lossy(), &headers, s.rows.iter().map(|r| r.iter().map(cell_csv).collect()).collect())?;
                out.push(f.display().to_string());
            }
            Ok(out)
        } else {
            let p = if ext == "xlsx" { p } else { p.with_extension("xlsx") };
            write_xlsx(&p, &sheets)?;
            Ok(vec![p.display().to_string()])
        }
    })
    .await
    .map_err(|e| AppError::Msg(e.to_string()))??;
    Ok(ExportResult { files, cards: counts.0, copies: counts.1, transactions: counts.2, wantlist: counts.3 })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::{count, TestApp};

    fn import(app: &TestApp, file: &Path, on_duplicate: &str) -> R<ImportResult> {
        let table = read_table(file, None)?;
        let mapping = suggest(&table.headers, &[]);
        run_import(&app.state, file.to_string_lossy().into_owned(), None, mapping, ImportOptions { on_duplicate: on_duplicate.into() })
    }

    fn csv(app: &TestApp, text: &str) -> PathBuf {
        let f = app.dir.join("cartas.csv");
        std::fs::write(&f, text).unwrap();
        f
    }

    const CSV: &str = "Colección;Temporada;Número;Jugador;Ejemplares\nLiga;2025-2026;1;Pedri;1\nLiga;2025-2026;2;Gavi;0\n;;3;Sin colección;1\n";

    #[test]
    fn importar_crea_lo_nuevo_y_no_duplica() {
        let app = TestApp::new();
        let f = csv(&app, CSV);
        let r = import(&app, &f, "skip").unwrap();
        assert_eq!((r.created, r.copies, r.errors), (2, 1, 1));

        let r = import(&app, &f, "skip").unwrap();
        assert_eq!((r.created, r.skipped), (0, 2));
        // Al actualizar tampoco se suman ejemplares que ya están.
        let r = import(&app, &f, "update").unwrap();
        assert_eq!((r.updated, r.copies), (2, 0));
        assert_eq!((count(&app, "cards"), count(&app, "copies"), count(&app, "collections")), (2, 1, 1));
    }

    #[test]
    fn actualizar_no_borra_datos_con_celdas_vacias() {
        let app = TestApp::new();
        import(&app, &csv(&app, CSV), "skip").unwrap();
        app.sql("UPDATE cards SET notes = 'firmada' WHERE number = '1'");
        import(&app, &csv(&app, "Colección;Temporada;Número;Jugador;Notas\nLiga;2025-2026;1;;\n"), "update").unwrap();
        let (player, notes): (String, String) = app
            .state
            .conn()
            .unwrap()
            .query_row("SELECT p.name, c.notes FROM cards c JOIN players p ON p.id = c.player_id WHERE c.number = '1'", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!((player.as_str(), notes.as_str()), ("Pedri", "firmada"));
        assert_eq!(count(&app, "copies"), 1);
    }

    #[test]
    fn si_la_importacion_falla_no_queda_nada_a_medias() {
        let app = TestApp::new();
        app.sql("CREATE TEMP TRIGGER falla BEFORE INSERT ON cards WHEN NEW.number = '2' BEGIN SELECT RAISE(ABORT, 'fallo'); END");
        assert!(import(&app, &csv(&app, CSV), "skip").is_err());
        assert_eq!((count(&app, "cards"), count(&app, "copies"), count(&app, "collections"), count(&app, "players")), (0, 0, 0, 0));
    }

    #[test]
    fn lo_exportado_se_importa_igual() {
        let app = TestApp::new();
        import(&app, &csv(&app, CSV), "skip").unwrap();
        let xlsx = app.dir.join("todo.xlsx");
        write_xlsx(&xlsx, &build_sheets(&app.state.conn().unwrap()).unwrap()).unwrap();

        let r = import(&app, &xlsx, "skip").unwrap();
        assert_eq!((r.created, r.skipped, r.errors), (0, 2, 0));
        let other = TestApp::new();
        let r = import(&other, &xlsx, "skip").unwrap();
        assert_eq!((r.created, r.copies, r.errors), (2, 1, 0));
    }
}
