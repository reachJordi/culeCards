CREATE TABLE publishers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  country TEXT,
  notes TEXT
);

CREATE TABLE collections (
  id INTEGER PRIMARY KEY,
  publisher_id INTEGER NOT NULL REFERENCES publishers(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  season TEXT,                       -- '2025-26'
  total_cards INTEGER,               -- tamaño oficial; NULL si se desconoce
  notes TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (publisher_id, name, season)
);

CREATE TABLE players (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  position TEXT,
  first_year INTEGER,
  last_year INTEGER,                 -- NULL = sigue en el club
  notes TEXT
);
CREATE INDEX idx_players_name ON players(name COLLATE NOCASE);

-- Carta = entrada de catálogo (existe aunque no se posea).
CREATE TABLE cards (
  id INTEGER PRIMARY KEY,
  collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE RESTRICT,
  player_id INTEGER REFERENCES players(id) ON DELETE SET NULL,
  number TEXT NOT NULL,              -- texto: '64', '45-A'
  number_sort INTEGER,               -- parte numérica para ordenar
  title TEXT,                        -- para cartas sin jugador (escudo, plantilla…)
  card_type TEXT NOT NULL DEFAULT 'Base',
  cover_photo_id INTEGER REFERENCES photos(id) ON DELETE SET NULL,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (collection_id, number, card_type)
);
CREATE INDEX idx_cards_collection ON cards(collection_id, number_sort);
CREATE INDEX idx_cards_player ON cards(player_id);
CREATE INDEX idx_cards_created ON cards(created_at DESC, id DESC);

-- Ejemplar = unidad física poseída. "Repetida" = carta con más de un ejemplar activo.
CREATE TABLE copies (
  id INTEGER PRIMARY KEY,
  card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  condition TEXT NOT NULL DEFAULT 'Perfecta',   -- Perfecta | Buena | Con defectos
  location TEXT,                                -- 'Archivador 3 · hoja 12'
  destination TEXT NOT NULL DEFAULT 'coleccion',-- coleccion | venta | cambio | reservada
  asking_price_cents INTEGER,
  acquired_at TEXT,
  disposed_at TEXT,                             -- NULL = sigue en mi poder
  notes TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_copies_card_active ON copies(card_id) WHERE disposed_at IS NULL;
CREATE INDEX idx_copies_destination ON copies(destination) WHERE disposed_at IS NULL;

-- Un archivo por contenido (SHA-256): sin duplicados en disco.
CREATE TABLE photos (
  id INTEGER PRIMARY KEY,
  sha256 TEXT NOT NULL UNIQUE,
  ext TEXT NOT NULL,                 -- 'webp' | 'jpg'
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE photo_links (
  id INTEGER PRIMARY KEY,
  photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  card_id INTEGER REFERENCES cards(id) ON DELETE CASCADE,
  copy_id INTEGER REFERENCES copies(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'anverso',  -- anverso | reverso | detalle
  position INTEGER NOT NULL DEFAULT 0,
  CHECK ((card_id IS NOT NULL) <> (copy_id IS NOT NULL))
);
CREATE INDEX idx_photo_links_card ON photo_links(card_id, position);
CREATE INDEX idx_photo_links_copy ON photo_links(copy_id, position);

-- Características personalizadas (modelo EAV acotado).
CREATE TABLE custom_fields (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  scope TEXT NOT NULL,               -- 'card' | 'copy'
  field_type TEXT NOT NULL,          -- text | number | boolean | option
  options_json TEXT,                 -- lista de opciones si field_type = 'option'
  position INTEGER NOT NULL DEFAULT 0,
  UNIQUE (scope, name)
);

CREATE TABLE custom_values (
  field_id INTEGER NOT NULL REFERENCES custom_fields(id) ON DELETE CASCADE,
  entity_id INTEGER NOT NULL,        -- cards.id o copies.id según scope del campo
  value TEXT NOT NULL,
  PRIMARY KEY (field_id, entity_id)
) WITHOUT ROWID;
CREATE INDEX idx_custom_values_lookup ON custom_values(field_id, value);

CREATE TABLE transactions (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,                -- compra | venta | cambio
  occurred_at TEXT NOT NULL,
  counterparty TEXT,                 -- 'Wallapop', 'En persona'…
  concept TEXT,
  amount_cents INTEGER NOT NULL DEFAULT 0,  -- negativo = gasto, positivo = ingreso
  notes TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_tx_date ON transactions(occurred_at DESC, id DESC);
CREATE INDEX idx_tx_kind ON transactions(kind, occurred_at DESC);

CREATE TABLE transaction_items (
  id INTEGER PRIMARY KEY,
  transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  copy_id INTEGER REFERENCES copies(id) ON DELETE SET NULL,
  direction TEXT NOT NULL,           -- 'in' (entra en la colección) | 'out' (sale)
  amount_cents INTEGER               -- reparto del importe por ejemplar; coste del ejemplar
);
CREATE INDEX idx_tx_items_copy ON transaction_items(copy_id);
CREATE INDEX idx_tx_items_tx ON transaction_items(transaction_id);

-- Valoración por carta (opcionalmente por ejemplar). La vigente es la más reciente.
CREATE TABLE valuations (
  id INTEGER PRIMARY KEY,
  card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  copy_id INTEGER REFERENCES copies(id) ON DELETE CASCADE,
  value_cents INTEGER NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  valued_at TEXT NOT NULL
);
CREATE INDEX idx_valuations_card ON valuations(card_id, valued_at DESC);

CREATE TABLE wantlist (
  card_id INTEGER PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE,
  priority INTEGER NOT NULL DEFAULT 2,   -- 1 alta | 2 media | 3 baja
  max_price_cents INTEGER,
  last_seen_cents INTEGER,
  notes TEXT,
  added_at TEXT NOT NULL
);
CREATE INDEX idx_wantlist_priority ON wantlist(priority, added_at);

-- Historial (auditoría legible para la ficha).
CREATE TABLE history (
  id INTEGER PRIMARY KEY,
  entity TEXT NOT NULL,              -- 'card' | 'copy' | 'collection' | 'system'
  entity_id INTEGER,
  action TEXT NOT NULL,
  detail_json TEXT,
  at TEXT NOT NULL
);
CREATE INDEX idx_history_entity ON history(entity, entity_id, at DESC);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) WITHOUT ROWID;

-- Serie mensual para el gráfico de valor (una fila por mes, no se recalcula el pasado).
CREATE TABLE value_snapshots (
  month TEXT PRIMARY KEY,            -- '2026-11'
  total_value_cents INTEGER NOT NULL,
  cards_count INTEGER NOT NULL,
  copies_count INTEGER NOT NULL
) WITHOUT ROWID;

-- Búsqueda de texto (barra global y biblioteca).
CREATE VIRTUAL TABLE cards_fts USING fts5(
  player, collection, publisher, number, card_type, title,
  content='', contentless_delete=1, tokenize='unicode61 remove_diacritics 2'
);
-- Se mantiene reindexando la fila afectada desde Rust (db::reindex_card).
