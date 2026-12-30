mod commands;
mod db;
mod paths;
mod photos;
#[cfg(test)]
mod testutil;

use std::sync::{Mutex, MutexGuard};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

pub struct AppState {
    pub db: Mutex<rusqlite::Connection>,
    pub paths: paths::AppPaths,
    pub backup: commands::backup::BackupState,
}

impl AppState {
    pub fn conn(&self) -> db::R<MutexGuard<'_, rusqlite::Connection>> {
        self.db
            .lock()
            .map_err(|_| db::AppError::Msg("La conexión a la base de datos no está disponible".into()))
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let paths = paths::resolve()?;
            let version = app.package_info().version.to_string();
            let mut conn = db::open_raw(&paths.data_dir.join(db::DB_FILE))?;
            // Base existente con un esquema anterior: copia «Antes de actualizar» y después migrar.
            let current = db::schema_version(&conn);
            let pre = if current > 0 && current < db::expected_schema_version() {
                Some(commands::backup::before_update(&conn, &paths.data_dir, &version))
            } else {
                None
            };
            db::migrate(&mut conn)?;
            match pre {
                Some(Ok(Some(item))) => {
                    let _ = db::log_history(&conn, "system", None, "backup", &format!("Copia antes de actualizar el esquema {current} → {} · {}", db::expected_schema_version(), item.file()));
                }
                Some(Err(e)) => {
                    let _ = db::log_history(&conn, "system", None, "backup_failed", &format!("No se pudo crear la copia antes de actualizar: {e}"));
                }
                _ => {}
            }
            let portable = paths.portable;
            let webview_dir = paths.data_dir.join("webview");
            // El protocolo de assets solo sirve fotos y miniaturas de la carpeta de datos.
            let scope = app.asset_protocol_scope();
            scope.allow_directory(paths.data_dir.join("photos"), true)?;
            scope.allow_directory(paths.data_dir.join("thumbs"), true)?;
            app.manage(AppState { db: Mutex::new(conn), paths, backup: Default::default() });

            let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("CULÉ CARDS")
                .inner_size(1440.0, 900.0)
                .min_inner_size(1100.0, 700.0)
                .center();
            if portable {
                // En modo portable, los datos de WebView2 también viven junto al ejecutable.
                builder = builder.data_directory(webview_dir);
            }
            builder.build()?;
            commands::backup::auto_on_start(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::system::app_info,
            commands::system::sidebar_counts,
            commands::system::dashboard_summary,
            commands::system::report_missing_cards,
            commands::system::recent_cards,
            commands::system::recent_activity,
            commands::catalog::publishers_list,
            commands::catalog::publisher_save,
            commands::catalog::publisher_delete,
            commands::catalog::collections_list,
            commands::catalog::collection_seasons,
            commands::catalog::collection_save,
            commands::catalog::collection_delete,
            commands::catalog::series_list,
            commands::catalog::series_save,
            commands::catalog::series_delete,
            commands::catalog::players_list,
            commands::catalog::players_count,
            commands::catalog::player_get,
            commands::catalog::player_save,
            commands::catalog::player_delete,
            commands::catalog::card_types,
            commands::cards::cards_list,
            commands::cards::cards_count,
            commands::cards::cards_facets,
            commands::cards::card_get,
            commands::cards::card_save,
            commands::cards::card_delete,
            commands::cards::copy_save,
            commands::cards::copy_dispose,
            commands::cards::copy_delete,
            commands::photos::settings_get,
            commands::photos::settings_set,
            commands::photos::photos_list,
            commands::photos::photo_add,
            commands::photos::photo_remove,
            commands::photos::photo_set_role,
            commands::photos::card_set_cover,
            commands::photos::collection_set_cover,
            commands::photos::collection_remove_cover,
            commands::photos::storage_usage,
            commands::photos::thumbs_rebuild,
            commands::photos::db_compact,
            commands::market::duplicates_summary,
            commands::market::duplicates_list,
            commands::market::copies_set_destination,
            commands::market::copies_set_price,
            commands::market::copies_dispose_bulk,
            commands::market::duplicates_export_csv,
            commands::market::wantlist_list,
            commands::market::wantlist_counts,
            commands::market::wantlist_save,
            commands::market::wantlist_remove,
            commands::market::wantlist_export_csv,
            commands::economy::transaction_save,
            commands::economy::transaction_delete,
            commands::economy::transaction_get,
            commands::economy::transactions_list,
            commands::economy::transaction_counterparties,
            commands::economy::transactions_export_csv,
            commands::economy::economy_summary,
            commands::economy::economy_monthly,
            commands::economy::top_value_cards,
            commands::economy::value_series,
            commands::economy::valuation_add,
            commands::economy::valuation_delete,
            commands::backup::backup_settings_get,
            commands::backup::backup_settings_set,
            commands::backup::backup_create,
            commands::backup::export_full,
            commands::backup::backup_cancel,
            commands::backup::backup_status,
            commands::backup::backup_list,
            commands::backup::backup_delete,
            commands::backup::backup_verify,
            commands::backup::backup_restore,
            commands::custom::custom_fields_list,
            commands::custom::custom_field_save,
            commands::custom::custom_field_delete,
            commands::custom::custom_fields_reorder,
            commands::custom::custom_values_set,
            commands::quick::quick_add_preview,
            commands::quick::quick_add_commit,
            commands::quick::cards_obtain,
            commands::quick::cards_obtain_undo,
            commands::io::export_tabular,
            commands::io::import_preview,
            commands::io::import_validate,
            commands::io::import_commit,
        ])
        .run(tauri::generate_context!())
        .expect("error al iniciar CULÉ CARDS");
}
