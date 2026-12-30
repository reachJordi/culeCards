//! Alta rápida de una colección (texto pegado) y marcado de cartas como conseguidas, en lote y con vuelta atrás.

use super::cards::{check_condition, check_date, insert_copy, resolve_player};
use crate::db::{self, clean, err, log_history, now, R};
use crate::AppState;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use tauri::State;

const MAX_CARDS: usize = 2000;

// ======================= Alta rápida =======================

#[derive(Debug, PartialEq)]
struct Entry {
    number: String,
    name: String,
    card_type: Option<String>,
}

/// ¿Parece un número de carta? Lleva alguna cifra («12», «P496», «71bis») o es una clave en mayúsculas («LE-AG», «LEPA»).
fn is_number(t: &str) -> bool {
    t.len() <= 16
        && (t.chars().any(|c| c.is_ascii_digit())
            || (t.chars().count() >= 2 && t.chars().all(|c| c.is_uppercase() || c == '-') && t.chars().any(char::is_alphabetic)))
}

fn parse_entry(raw: &str) -> Result<Entry, &'static str> {
    let mut text = raw.trim();
    for prefix in ["Nº", "nº", "N°", "n°", "#"] {
        text = text.strip_prefix(prefix).unwrap_or(text).trim_start();
    }
    let (first, rest) = text.split_once(char::is_whitespace).unwrap_or((text, ""));
    let number = first.trim_end_matches(['.', ':', ')', '-', '–', '—']);
    if !is_number(number) {
        return Err("No empieza por el número de la carta");
    }
    let mut name = rest.trim_start_matches(|c: char| c.is_whitespace() || "-–—.:".contains(c)).trim();
    let mut card_type = None;
    if let Some((before, inside)) = name.strip_suffix(')').and_then(|n| n.rsplit_once('(')) {
        if !before.trim().is_empty() {
            card_type = clean(Some(inside.into()));
            name = before.trim();
        }
    }
    if name.is_empty() {
        return Err("Falta el nombre");
    }
    Ok(Entry { number: number.into(), name: name.into(), card_type })
}

/// Una carta por línea o separadas por comas, puntos y comas o «·». Con tabuladores (pegado de Excel): número, nombre y tipo.
fn parse_text(text: &str) -> Vec<(String, Result<Entry, &'static str>)> {
    let mut out = vec![];
    for line in text.lines().filter(|l| !l.trim().is_empty()) {
        if line.trim().contains('\t') {
            let cols: Vec<&str> = line.trim().split('\t').map(str::trim).collect();
            let (number, name) = (cols[0], cols[1]);
            let entry = if number.is_empty() {
                Err("No empieza por el número de la carta")
            } else if name.is_empty() {
                Err("Falta el nombre")
            } else {
                Ok(Entry { number: number.into(), name: name.into(), card_type: clean(cols.get(2).map(|t| t.to_string())) })
            };
            out.push((line.trim().replace('\t', " "), entry));
        } else {
            out.extend(line.split([',', ';', '·']).map(str::trim).filter(|p| !p.is_empty()).map(|p| (p.to_string(), parse_entry(p))));
        }
    }
    out
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickRow {
    /// nueva | existente | repetida | error
    status: &'static str,
    text: String,
    number: String,
    name: String,
    card_type: String,
    new_player: bool,
    message: Option<String>,
}

fn plan(conn: &Connection, collection_id: i64, text: &str, default_type: &str) -> R<Vec<QuickRow>> {
    if !db::exists(conn, "SELECT 1 FROM collections WHERE id = ?1", collection_id)? {
        return err("La colección seleccionada no existe");
    }
    let parsed = parse_text(text);
    if parsed.len() > MAX_CARDS {
        return err(format!("Son demasiadas cartas de una vez (máximo {MAX_CARDS})"));
    }
    let mut seen = HashSet::new();
    let mut rows = vec![];
    for (text, entry) in parsed {
        let e = match entry {
            Ok(e) => e,
            Err(m) => {
                rows.push(QuickRow { status: "error", text, number: String::new(), name: String::new(), card_type: String::new(), new_player: false, message: Some(m.into()) });
                continue;
            }
        };
        let card_type = e.card_type.unwrap_or_else(|| default_type.to_string());
        let existing: Option<String> = conn
            .query_row(
                "SELECT COALESCE(p.name, c.title, 'Carta sin nombre') FROM cards c LEFT JOIN players p ON p.id = c.player_id
                 WHERE c.collection_id = ?1 AND c.number = ?2 COLLATE NOCASE AND c.card_type = ?3 COLLATE NOCASE LIMIT 1",
                params![collection_id, e.number, card_type],
                |r| r.get(0),
            )
            .optional()?;
        let (status, message) = if !seen.insert((e.number.to_lowercase(), card_type.to_lowercase())) {
            ("repetida", Some("Repetida en la lista: se usa la primera".to_string()))
        } else if let Some(name) = existing {
            ("existente", Some(format!("Ya existe ({name}): no se cambia")))
        } else {
            ("nueva", None)
        };
        let new_player = status == "nueva"
            && conn.query_row("SELECT 1 FROM players WHERE name = ?1 COLLATE NOCASE", [&e.name], |_| Ok(())).optional()?.is_none();
        rows.push(QuickRow { status, text, number: e.number, name: e.name, card_type, new_player, message });
    }
    Ok(rows)
}

fn default_type(t: Option<String>) -> String {
    clean(t).unwrap_or_else(|| "Base".into())
}

#[tauri::command]
pub async fn quick_add_preview(state: State<'_, AppState>, collection_id: i64, text: String, card_type: Option<String>) -> R<Vec<QuickRow>> {
    plan(&*state.conn()?, collection_id, &text, &default_type(card_type))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickAddInput {
    collection_id: i64,
    text: String,
    card_type: Option<String>,
    /// Añade un ejemplar a cada carta nueva.
    owned: bool,
    acquired_at: Option<String>,
}

fn quick_add(state: &AppState, input: QuickAddInput) -> R<usize> {
    let acquired_at = clean(input.acquired_at);
    check_date(&acquired_at)?;
    let mut conn = state.conn()?;
    let tx = conn.transaction()?;
    let rows = plan(&tx, input.collection_id, &input.text, &default_type(input.card_type))?;
    let errors = rows.iter().filter(|r| r.status == "error").count();
    if errors > 0 {
        return err(format!("Hay {errors} líneas que no se entienden: corrígelas o bórralas"));
    }
    let ts = now();
    let mut created = 0;
    for row in rows.into_iter().filter(|r| r.status == "nueva") {
        let player_id = resolve_player(&tx, Some(row.name))?;
        tx.execute(
            "INSERT INTO cards (collection_id, player_id, number, number_sort, card_type, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
            params![input.collection_id, player_id, row.number, db::number_sort(&row.number), row.card_type, ts],
        )?;
        let id = tx.last_insert_rowid();
        log_history(&tx, "card", Some(id), "created", &format!("Carta Nº {} añadida al catálogo (alta rápida)", row.number))?;
        if input.owned {
            insert_copy(&tx, id, "Perfecta".into(), None, "coleccion".into(), None, acquired_at.clone(), None, " · alta rápida")?;
        }
        db::reindex_card(&tx, id)?;
        created += 1;
    }
    if created == 0 {
        return err("No hay ninguna carta nueva que añadir");
    }
    tx.commit()?;
    Ok(created)
}

#[tauri::command]
pub async fn quick_add_commit(state: State<'_, AppState>, input: QuickAddInput) -> R<usize> {
    quick_add(&state, input)
}

// ======================= Marcar «la tengo» =======================

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ObtainInput {
    card_ids: Vec<i64>,
    condition: String,
    location: Option<String>,
    acquired_at: Option<String>,
}

/// Entrada de la wantlist retirada al conseguir la carta; hace falta para deshacer.
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct WantRow {
    card_id: i64,
    priority: i64,
    max_price_cents: Option<i64>,
    last_seen_cents: Option<i64>,
    notes: Option<String>,
    added_at: String,
}

/// Lo hecho por `cards_obtain`, tal como lo necesita `cards_obtain_undo`.
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Obtained {
    copy_ids: Vec<i64>,
    wants: Vec<WantRow>,
}

/// Añade un ejemplar a cada carta que no tienes. Las que ya tienes no cambian.
fn obtain(state: &AppState, input: ObtainInput) -> R<Obtained> {
    check_condition(&input.condition)?;
    let (location, acquired_at) = (clean(input.location), clean(input.acquired_at));
    check_date(&acquired_at)?;
    let mut conn = state.conn()?;
    let tx = conn.transaction()?;
    let mut done = Obtained { copy_ids: vec![], wants: vec![] };
    for id in input.card_ids {
        if !db::exists(&tx, "SELECT 1 FROM cards WHERE id = ?1", id)? {
            return err("Alguna de las cartas ya no existe");
        }
        if db::exists(&tx, "SELECT 1 FROM copies WHERE card_id = ?1 AND disposed_at IS NULL LIMIT 1", id)? {
            continue;
        }
        let want = tx
            .query_row("SELECT card_id, priority, max_price_cents, last_seen_cents, notes, added_at FROM wantlist WHERE card_id = ?1", [id], |r| {
                Ok(WantRow { card_id: r.get(0)?, priority: r.get(1)?, max_price_cents: r.get(2)?, last_seen_cents: r.get(3)?, notes: r.get(4)?, added_at: r.get(5)? })
            })
            .optional()?;
        done.wants.extend(want);
        done.copy_ids.push(insert_copy(&tx, id, input.condition.clone(), location.clone(), "coleccion".into(), None, acquired_at.clone(), None, "")?);
    }
    tx.commit()?;
    Ok(done)
}

/// Quita los ejemplares recién añadidos y devuelve las cartas a la wantlist. Si alguno ya se ha usado, no cambia nada.
fn undo(state: &AppState, done: Obtained) -> R<()> {
    let mut conn = state.conn()?;
    let tx = conn.transaction()?;
    for id in done.copy_ids {
        let card_id: Option<i64> = tx
            .query_row(
                "SELECT card_id FROM copies WHERE id = ?1 AND disposed_at IS NULL
                   AND NOT EXISTS (SELECT 1 FROM photo_links WHERE copy_id = ?1)
                   AND NOT EXISTS (SELECT 1 FROM transaction_items WHERE copy_id = ?1)
                   AND NOT EXISTS (SELECT 1 FROM valuations WHERE copy_id = ?1)",
                [id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(card_id) = card_id else { return err("Ya no se puede deshacer: algún ejemplar ha cambiado desde entonces") };
        tx.execute("DELETE FROM copies WHERE id = ?1", [id])?;
        log_history(&tx, "card", Some(card_id), "copy_deleted", "Ejemplar eliminado (deshacer)")?;
    }
    for w in done.wants {
        tx.execute(
            "INSERT OR IGNORE INTO wantlist (card_id, priority, max_price_cents, last_seen_cents, notes, added_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![w.card_id, w.priority, w.max_price_cents, w.last_seen_cents, w.notes, w.added_at],
        )?;
    }
    tx.commit()?;
    Ok(())
}

#[tauri::command]
pub async fn cards_obtain(state: State<'_, AppState>, input: ObtainInput) -> R<Obtained> {
    obtain(&state, input)
}

#[tauri::command]
pub async fn cards_obtain_undo(state: State<'_, AppState>, done: Obtained) -> R<()> {
    undo(&state, done)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::{count, TestApp};

    fn entry(number: &str, name: &str, card_type: Option<&str>) -> Result<Entry, &'static str> {
        Ok(Entry { number: number.into(), name: name.into(), card_type: card_type.map(Into::into) })
    }

    fn app() -> TestApp {
        let app = TestApp::new();
        app.sql(
            "INSERT INTO publishers (id, name) VALUES (1, 'Panini');
             INSERT INTO collections (id, publisher_id, name, created_at) VALUES (1, 1, 'Liga', '');
             INSERT INTO players (id, name) VALUES (1, 'Pedri');
             INSERT INTO cards (id, collection_id, player_id, number, created_at, updated_at) VALUES (1, 1, 1, '8', '', ''), (2, 1, 1, '9', '', '');
             INSERT INTO copies (card_id, created_at) VALUES (1, '');
             INSERT INTO wantlist (card_id, priority, max_price_cents, notes, added_at) VALUES (2, 1, 500, 'perfecta', 'ayer');",
        );
        app
    }

    fn add(app: &TestApp, text: &str, owned: bool) -> R<usize> {
        quick_add(&app.state, QuickAddInput { collection_id: 1, text: text.into(), card_type: None, owned, acquired_at: None })
    }

    #[test]
    fn interpreta_los_formatos_habituales() {
        let got: Vec<_> = parse_text("1 Ter Stegen, 2. Koundé; Nº 71bis - Messi · LE-AG Ansu Fati\nP496\tGavi\tEspecial\nLE5 Neymar / Messi (Edición limitada)\n\n")
            .into_iter()
            .map(|r| r.1)
            .collect();
        assert_eq!(
            got,
            [
                entry("1", "Ter Stegen", None),
                entry("2", "Koundé", None),
                entry("71bis", "Messi", None),
                entry("LE-AG", "Ansu Fati", None),
                entry("P496", "Gavi", Some("Especial")),
                entry("LE5", "Neymar / Messi", Some("Edición limitada")),
            ]
        );
        assert!(parse_entry("Ter Stegen").is_err());
        assert!(parse_entry("12").is_err());
    }

    #[test]
    fn el_alta_rapida_no_toca_lo_que_ya_existe() {
        let app = app();
        assert_eq!(add(&app, "8 Otro nombre\n10 Gavi\n10 Repetida\n11 pedri", true).unwrap(), 2);
        assert_eq!((count(&app, "cards"), count(&app, "copies"), count(&app, "players")), (4, 3, 2));
        assert!(add(&app, "8 Otro nombre", true).is_err());
    }

    #[test]
    fn con_lineas_mal_escritas_no_se_crea_nada() {
        let app = app();
        assert!(add(&app, "10 Gavi\nsin número", false).is_err());
        assert_eq!((count(&app, "cards"), count(&app, "players")), (2, 1));
    }

    #[test]
    fn conseguir_en_lote_y_deshacer() {
        let app = app();
        let input = |ids: &[i64]| ObtainInput { card_ids: ids.to_vec(), condition: "Buena".into(), location: None, acquired_at: None };
        let done = obtain(&app.state, input(&[1, 2])).unwrap();
        // La 1 ya la tenías: solo se añade la 2, que sale de la wantlist.
        assert_eq!((done.copy_ids.len(), count(&app, "copies"), count(&app, "wantlist")), (1, 2, 0));

        undo(&app.state, done.clone()).unwrap();
        assert_eq!((count(&app, "copies"), count(&app, "wantlist")), (1, 1));
        let want: (i64, i64, String, String) = app
            .state
            .conn()
            .unwrap()
            .query_row("SELECT priority, max_price_cents, notes, added_at FROM wantlist", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .unwrap();
        assert_eq!(want, (1, 500, "perfecta".into(), "ayer".into()));
        assert!(undo(&app.state, done).is_err());

        // Si una carta no existe, no se marca ninguna.
        assert!(obtain(&app.state, input(&[2, 999])).is_err());
        assert_eq!(count(&app, "copies"), 1);
    }
}
