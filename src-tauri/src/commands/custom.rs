//! Características personalizadas (modelo EAV acotado: `custom_fields` + `custom_values`).
//!
//! Tipos: `text`, `number`, `boolean`, `option`. Ámbito: `card` (la carta del catálogo) o `copy`
//! (cada ejemplar). Los valores se guardan normalizados como texto:
//! número con punto decimal, booleano `true`/`false` y la opción tal cual.

use crate::db::{clean, err, is_unique_violation, log_history, R};
use crate::AppState;
use rusqlite::types::Value;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::State;

pub const SCOPES: [&str; 2] = ["card", "copy"];
pub const TYPES: [&str; 4] = ["text", "number", "boolean", "option"];
const MAX_TEXT: usize = 500;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct FieldDto {
    pub id: i64,
    pub name: String,
    pub scope: String,
    pub field_type: String,
    pub options: Vec<String>,
    pub position: i64,
    pub uses: i64,
}

pub fn list_fields(conn: &Connection, scope: Option<&str>) -> R<Vec<FieldDto>> {
    let rows = conn
        .prepare(
            "SELECT f.id, f.name, f.scope, f.field_type, f.options_json, f.position,
                    (SELECT COUNT(*) FROM custom_values v WHERE v.field_id = f.id)
             FROM custom_fields f WHERE ?1 IS NULL OR f.scope = ?1 ORDER BY f.scope, f.position, f.id",
        )?
        .query_map([scope], |r| {
            let opts: Option<String> = r.get(4)?;
            Ok(FieldDto {
                id: r.get(0)?,
                name: r.get(1)?,
                scope: r.get(2)?,
                field_type: r.get(3)?,
                options: opts.and_then(|o| serde_json::from_str(&o).ok()).unwrap_or_default(),
                position: r.get(5)?,
                uses: r.get(6)?,
            })
        })?
        .collect::<Result<_, _>>()?;
    Ok(rows)
}

#[tauri::command]
pub async fn custom_fields_list(state: State<'_, AppState>) -> R<Vec<FieldDto>> {
    let conn = state.conn()?;
    list_fields(&conn, None)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldInput {
    id: Option<i64>,
    name: String,
    scope: String,
    field_type: String,
    #[serde(default)]
    options: Vec<String>,
}

#[tauri::command]
pub async fn custom_field_save(state: State<'_, AppState>, input: FieldInput) -> R<i64> {
    let name = clean(Some(input.name)).ok_or_else(|| crate::db::AppError::Msg("El nombre del campo es obligatorio".into()))?;
    if name.chars().count() > 60 {
        return err("El nombre es demasiado largo (máximo 60 caracteres)");
    }
    if !SCOPES.contains(&input.scope.as_str()) {
        return err("Ámbito no válido");
    }
    if !TYPES.contains(&input.field_type.as_str()) {
        return err("Tipo de campo no válido");
    }
    let mut options: Vec<String> = vec![];
    if input.field_type == "option" {
        for o in input.options.iter().map(|o| o.trim()).filter(|o| !o.is_empty()) {
            if o.chars().count() > 60 {
                return err(format!("Opción demasiado larga: {o}"));
            }
            if options.iter().any(|x: &String| x.to_lowercase() == o.to_lowercase()) {
                return err(format!("Opción repetida: {o}"));
            }
            options.push(o.to_string());
        }
        if options.is_empty() {
            return err("Una lista de opciones necesita al menos una opción");
        }
        if options.len() > 100 {
            return err("Demasiadas opciones (máximo 100)");
        }
    }
    let opts_json = if options.is_empty() { None } else { Some(serde_json::to_string(&options).unwrap_or_default()) };
    let conn = state.conn()?;
    // La restricción UNIQUE distingue mayúsculas; «Acabado» y «acabado» deben ser el mismo campo.
    let clash: Option<i64> = conn
        .query_row(
            "SELECT id FROM custom_fields WHERE scope = ?1 AND name = ?2 COLLATE NOCASE AND id <> COALESCE(?3, -1)",
            params![input.scope, name, input.id],
            |r| r.get(0),
        )
        .optional()?;
    if clash.is_some() {
        return err(format!("Ya existe un campo «{name}» con ese ámbito"));
    }
    let res = match input.id {
        Some(id) => {
            let old: Option<(String, String, i64)> = conn
                .query_row(
                    "SELECT scope, field_type, (SELECT COUNT(*) FROM custom_values WHERE field_id = ?1) FROM custom_fields WHERE id = ?1",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?;
            let Some((old_scope, old_type, uses)) = old else { return err("El campo no existe") };
            if uses > 0 && (old_scope != input.scope || old_type != input.field_type) {
                return err(format!("El campo ya tiene {uses} valores: no se puede cambiar su ámbito ni su tipo"));
            }
            if input.field_type == "option" && uses > 0 {
                let in_use: Vec<String> = conn
                    .prepare("SELECT DISTINCT value FROM custom_values WHERE field_id = ?1")?
                    .query_map([id], |r| r.get(0))?
                    .collect::<Result<_, _>>()?;
                if let Some(missing) = in_use.iter().find(|v| !options.contains(v)) {
                    let n: i64 = conn.query_row(
                        "SELECT COUNT(*) FROM custom_values WHERE field_id = ?1 AND value = ?2",
                        params![id, missing],
                        |r| r.get(0),
                    )?;
                    return err(format!("No se puede quitar la opción «{missing}»: la usan {n} valores"));
                }
            }
            conn.execute(
                "UPDATE custom_fields SET name = ?1, scope = ?2, field_type = ?3, options_json = ?4 WHERE id = ?5",
                params![name, input.scope, input.field_type, opts_json, id],
            )
            .map(|_| id)
        }
        None => {
            let pos: i64 = conn.query_row(
                "SELECT COALESCE(MAX(position), -1) + 1 FROM custom_fields WHERE scope = ?1",
                [&input.scope],
                |r| r.get(0),
            )?;
            conn.execute(
                "INSERT INTO custom_fields (name, scope, field_type, options_json, position) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![name, input.scope, input.field_type, opts_json, pos],
            )
            .map(|_| conn.last_insert_rowid())
        }
    };
    match res {
        Ok(id) => Ok(id),
        Err(e) if is_unique_violation(&e) => err(format!("Ya existe un campo «{name}» con ese ámbito")),
        Err(e) => Err(e.into()),
    }
}

#[tauri::command]
pub async fn custom_field_delete(state: State<'_, AppState>, id: i64) -> R<()> {
    let conn = state.conn()?;
    let name: Option<String> = conn.query_row("SELECT name FROM custom_fields WHERE id = ?1", [id], |r| r.get(0)).optional()?;
    let Some(name) = name else { return err("El campo no existe") };
    conn.execute("DELETE FROM custom_fields WHERE id = ?1", [id])?;
    log_history(&conn, "system", None, "custom_field_deleted", &format!("Campo personalizado eliminado: {name}"))?;
    Ok(())
}

#[tauri::command]
pub async fn custom_fields_reorder(state: State<'_, AppState>, ids: Vec<i64>) -> R<()> {
    let mut conn = state.conn()?;
    let tx = conn.transaction()?;
    for (i, id) in ids.iter().enumerate() {
        tx.execute("UPDATE custom_fields SET position = ?1 WHERE id = ?2", params![i as i64, id])?;
    }
    tx.commit()?;
    Ok(())
}

// ======================= Valores =======================

/// Valida y normaliza un valor según el tipo del campo. `Ok(None)` = vacío (se borra).
pub fn normalize(field: &FieldDto, raw: &str) -> Result<Option<String>, String> {
    let v = raw.trim();
    if v.is_empty() {
        return Ok(None);
    }
    match field.field_type.as_str() {
        "number" => {
            let t = v.replace(' ', "");
            let t = if t.contains(',') { t.replace('.', "").replace(',', ".") } else { t };
            match t.parse::<f64>() {
                Ok(n) if n.is_finite() => {
                    let s = format!("{n}");
                    Ok(Some(s))
                }
                _ => Err(format!("«{}»: «{v}» no es un número", field.name)),
            }
        }
        "boolean" => match crate::db::bool_word(v) {
            Some(b) => Ok(Some(if b { "true".into() } else { "false".into() })),
            None => Err(format!("«{}»: «{v}» no es sí o no", field.name)),
        },
        "option" => field
            .options
            .iter()
            .find(|o| o.to_lowercase() == v.to_lowercase())
            .map(|o| Some(o.clone()))
            .ok_or_else(|| format!("«{}»: «{v}» no es una de sus opciones ({})", field.name, field.options.join(", "))),
        _ => {
            if v.chars().count() > MAX_TEXT {
                Err(format!("«{}»: texto demasiado largo (máximo {MAX_TEXT} caracteres)", field.name))
            } else {
                Ok(Some(v.to_string()))
            }
        }
    }
}

/// Texto legible de un valor normalizado.
pub fn display(field_type: &str, v: &str) -> String {
    match (field_type, v) {
        ("boolean", "true") => "Sí".into(),
        ("boolean", "false") => "No".into(),
        ("number", n) => n.replace('.', ","),
        _ => v.to_string(),
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ValueDto {
    pub field_id: i64,
    pub entity_id: i64,
    pub value: String,
}

/// Valores de la carta y de todos sus ejemplares.
pub fn values_for_card(conn: &Connection, card_id: i64) -> R<Vec<ValueDto>> {
    let rows = conn
        .prepare(
            "SELECT v.field_id, v.entity_id, v.value FROM custom_values v JOIN custom_fields f ON f.id = v.field_id
             WHERE (f.scope = 'card' AND v.entity_id = ?1)
                OR (f.scope = 'copy' AND v.entity_id IN (SELECT id FROM copies WHERE card_id = ?1))
             ORDER BY f.position, f.id",
        )?
        .query_map([card_id], |r| Ok(ValueDto { field_id: r.get(0)?, entity_id: r.get(1)?, value: r.get(2)? }))?
        .collect::<Result<_, _>>()?;
    Ok(rows)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValueInput {
    field_id: i64,
    value: Option<String>,
}

/// Guarda valores de un ámbito para una entidad; los vacíos se borran.
pub fn set_values(conn: &Connection, scope: &str, entity_id: i64, values: &[(i64, Option<String>)]) -> R<usize> {
    let fields = list_fields(conn, Some(scope))?;
    let mut n = 0;
    for (field_id, raw) in values {
        let Some(f) = fields.iter().find(|f| f.id == *field_id) else {
            return err("Algún campo no existe o no corresponde a este ámbito");
        };
        match normalize(f, raw.as_deref().unwrap_or("")).map_err(crate::db::AppError::Msg)? {
            Some(v) => {
                conn.execute(
                    "INSERT INTO custom_values (field_id, entity_id, value) VALUES (?1, ?2, ?3)
                     ON CONFLICT(field_id, entity_id) DO UPDATE SET value = excluded.value",
                    params![field_id, entity_id, v],
                )?;
                n += 1;
            }
            None => {
                conn.execute("DELETE FROM custom_values WHERE field_id = ?1 AND entity_id = ?2", params![field_id, entity_id])?;
            }
        }
    }
    Ok(n)
}

#[tauri::command]
pub async fn custom_values_set(state: State<'_, AppState>, scope: String, entity_id: i64, values: Vec<ValueInput>) -> R<()> {
    if !SCOPES.contains(&scope.as_str()) {
        return err("Ámbito no válido");
    }
    let mut conn = state.conn()?;
    let (table, card_sql) = if scope == "card" {
        ("cards", "SELECT ?1")
    } else {
        ("copies", "SELECT card_id FROM copies WHERE id = ?1")
    };
    if !crate::db::exists(&conn, &format!("SELECT 1 FROM {table} WHERE id = ?1"), entity_id)? {
        return err(if scope == "card" { "La carta no existe" } else { "El ejemplar no existe" });
    }
    let card_id: i64 = conn.query_row(card_sql, [entity_id], |r| r.get(0))?;
    let tx = conn.transaction()?;
    let vals: Vec<(i64, Option<String>)> = values.into_iter().map(|v| (v.field_id, v.value)).collect();
    set_values(&tx, &scope, entity_id, &vals)?;
    log_history(&tx, "card", Some(card_id), "custom_updated", if scope == "card" { "Características editadas" } else { "Características del ejemplar editadas" })?;
    tx.commit()?;
    Ok(())
}

/// Valores en texto legible por entidad, para exportar: (entity_id, field_id) → texto.
pub fn display_map(conn: &Connection, scope: &str) -> R<std::collections::HashMap<(i64, i64), String>> {
    let mut map = std::collections::HashMap::new();
    let mut st = conn.prepare(
        "SELECT v.entity_id, v.field_id, f.field_type, v.value FROM custom_values v JOIN custom_fields f ON f.id = v.field_id WHERE f.scope = ?1",
    )?;
    let mut rows = st.query(params_from_iter([Value::Text(scope.into())].iter()))?;
    while let Some(r) = rows.next()? {
        let t: String = r.get(2)?;
        let v: String = r.get(3)?;
        map.insert((r.get(0)?, r.get(1)?), display(&t, &v));
    }
    Ok(map)
}
