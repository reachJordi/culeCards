//! Aplicación de prueba con su propia carpeta de datos temporal (nunca la del usuario).

use crate::{db, paths::AppPaths, AppState};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;

pub struct TestApp {
    pub state: AppState,
    pub dir: PathBuf,
}

impl TestApp {
    pub fn new() -> Self {
        static N: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!("culecards-test-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
        for sub in ["photos", "thumbs", "backups", "tmp"] {
            fs::create_dir_all(dir.join(sub)).unwrap();
        }
        let conn = db::open(&dir).unwrap();
        let state = AppState { db: Mutex::new(conn), paths: AppPaths { data_dir: dir.clone(), portable: true }, backup: Default::default() };
        TestApp { state, dir }
    }

    pub fn sql(&self, sql: &str) {
        self.state.conn().unwrap().execute_batch(sql).unwrap();
    }
}

impl Drop for TestApp {
    fn drop(&mut self) {
        if let Ok(mut c) = self.state.db.lock() {
            *c = rusqlite::Connection::open_in_memory().unwrap();
        }
        let _ = fs::remove_dir_all(&self.dir);
    }
}

pub fn count(app: &TestApp, table: &str) -> i64 {
    app.state.conn().unwrap().query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0)).unwrap()
}
