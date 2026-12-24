-- Series: agrupan colecciones de una misma línea de producto (Adrenalyn XL, Megacracks, Las Fichas…).
CREATE TABLE series (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  created_at TEXT NOT NULL
);
ALTER TABLE collections ADD COLUMN series_id INTEGER REFERENCES series(id) ON DELETE SET NULL;
CREATE INDEX idx_collections_series ON collections(series_id);
