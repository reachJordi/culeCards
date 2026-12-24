# CULÉ CARDS · Referencia técnica de implementación

Aplicación privada de escritorio para Windows, 100 % local y funcional sin Internet.
Este documento acompaña al prototipo visual (https://claude.ai/artifact/XoK5VuWCv3ZFcqXkpF26ri) y fija las decisiones que el prototipo no puede mostrar: modelo de datos, almacenamiento, copias, empaquetado.

> Los detalles de API de Tauri 2 y de crates marcados con **(verificar)** deben contrastarse con la documentación vigente antes de escribir código; el resto son decisiones de diseño del proyecto.

## 1. Pila

| Capa | Elección | Motivo |
|---|---|---|
| Escritorio | Tauri 2 | Instalador pequeño, backend Rust, sin servidor |
| Interfaz | React + TypeScript + Vite | — |
| Estilos | Tailwind CSS | Tokens del prototipo en `tailwind.config` |
| Base de datos | SQLite con `rusqlite` (feature `bundled`) | Una sola conexión de escritura en Rust, sin exponer SQL al frontend |
| Migraciones | `rusqlite_migration` (o `refinery`) **(verificar)** | Migraciones versionadas embebidas en el binario; `PRAGMA user_version` |
| Imágenes | crate `image` + codificador WebP con pérdida (`webp`/libwebp) **(verificar: el codificador WebP de `image` es solo sin pérdida)** | WebP calidad 85; JPEG como alternativa |
| Copias | `zip` + `sha2` | Archivo único verificable |
| CSV / Excel | `csv`, `calamine` (lectura xlsx), `rust_xlsxwriter` (escritura) | Todo en Rust, sin dependencias de pago |

Prohibido: Firebase, Supabase, bases de datos remotas, telemetría, analítica, autenticación, cualquier llamada de red en el arranque. El frontend no hace `fetch` a Internet; la CSP de Tauri solo permite el origen de la app y el protocolo de assets.

## 2. Estructura del repositorio

```
cule-cards/
├─ src/                      # React + TS
│  ├─ app/                   # router, layout con Sidebar
│  ├─ pages/                 # Dashboard, Biblioteca, Carta, Colecciones, Jugadores,
│  │                         # Editoriales, Repetidas, Wantlist, Economia, Configuracion, Backups
│  ├─ components/            # CardThumb, DataTable, Pagination, KpiTile, BarChart…
│  ├─ api/                   # un wrapper tipado por comando Tauri (invoke)
│  ├─ types/                 # DTOs compartidos (generados desde Rust con ts-rs o specta)
│  └─ i18n/                  # es, ca, en
├─ src-tauri/
│  ├─ src/
│  │  ├─ main.rs
│  │  ├─ paths.rs            # resolución de carpeta de datos (instalado / portable)
│  │  ├─ db/                 # conexión, migraciones, repositorios por entidad
│  │  ├─ commands/           # cards.rs, copies.rs, collections.rs, players.rs, publishers.rs,
│  │  │                      # wantlist.rs, economy.rs, photos.rs, backup.rs, import_export.rs, settings.rs
│  │  ├─ photos.rs           # ingestión, deduplicado, miniaturas
│  │  └─ backup.rs           # crear / verificar / restaurar
│  ├─ migrations/            # 0001_init.sql, 0002_….sql
│  ├─ icons/
│  └─ tauri.conf.json
└─ ARQUITECTURA.md
```

## 3. Carpeta de datos

Nunca rutas absolutas del desarrollador. `paths.rs` resuelve una única raíz `DATA_DIR`:

1. **Portable:** si junto al ejecutable existe el archivo `portable.flag`, `DATA_DIR = <carpeta del exe>\data`.
2. **Instalada:** se lee `%APPDATA%\CuleCards\bootstrap.json` (`{ "dataDir": "…" }`); si no existe, `DATA_DIR = %APPDATA%\CuleCards`.

`bootstrap.json` es lo único que vive fuera de `DATA_DIR`; permite que el usuario mueva sus datos (Configuración → Carpeta de datos → Cambiar…: copiar, verificar, actualizar puntero, borrar origen).

```
DATA_DIR/
├─ culecards.db              # SQLite (WAL)
├─ photos/ab/abcd…ef.webp    # original optimizado, nombre = SHA-256 del contenido
├─ thumbs/ab/abcd…ef.webp    # miniatura 320 px, mismo hash
├─ backups/                  # destino por defecto (configurable)
└─ tmp/                      # restauraciones e importaciones en curso
```

En la base de datos solo se guardan rutas **relativas** a `DATA_DIR` (de hecho, solo el hash). En modo portable hay que redirigir también la carpeta de datos de WebView2 a `data\webview` **(verificar: `data_directory` del `WebviewWindowBuilder` o variable `WEBVIEW2_USER_DATA_FOLDER`)**.

## 4. Modelo de datos (migración 0001)

Convenciones: claves `INTEGER PRIMARY KEY`; importes en **céntimos** (`INTEGER`); fechas en texto ISO 8601 UTC; `PRAGMA foreign_keys = ON`, `journal_mode = WAL`, `synchronous = NORMAL`.

```sql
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
  content='', tokenize='unicode61 remove_diacritics 2'
);
-- Mantener con triggers sobre cards/players/collections o reindexando la fila afectada desde Rust.
```

**Sin redundancia:** no se almacenan contadores de repetidas, progreso de colección ni totales; se derivan:

- Tengo / falta: `EXISTS (SELECT 1 FROM copies WHERE card_id = c.id AND disposed_at IS NULL)`.
- Repetidas de una carta: `COUNT(copias activas) - 1` cuando es > 0.
- Progreso de colección: cartas con copia activa / `COALESCE(total_cards, COUNT(cards))`.
- Valor vigente de una carta: última fila de `valuations`; valor total = suma por ejemplar activo.
- Coste de un ejemplar: `transaction_items.amount_cents` de su entrada `in`.

Si alguna agregación resulta lenta con datos reales, añadir una vista o tabla resumen mantenida por triggers **solo entonces**, con medición previa.

## 5. Rendimiento con miles de cartas

- **Paginación por cursor (keyset)**, nunca `OFFSET` grande: `WHERE (sort_key, id) < (?, ?) ORDER BY sort_key DESC, id DESC LIMIT 60`. Cada orden disponible en la biblioteca tiene su índice.
- El frontend solo mantiene la página visible; el total se obtiene con un `COUNT(*)` aparte, cacheado mientras no cambien los filtros.
- Cuadrícula virtualizada (`@tanstack/react-virtual`) si se ofrece desplazamiento continuo en lugar de páginas.
- Miniaturas con `<img loading="lazy" decoding="async">` servidas por el protocolo de assets de Tauri (`convertFileSrc`), con el `scope` limitado a `DATA_DIR/photos` y `DATA_DIR/thumbs` **(verificar configuración `assetProtocol`)**. El original solo se pide al abrir la ficha.
- Los comandos devuelven DTOs de listado ligeros (id, número, nombre, tipo, hash de miniatura, nº de copias, valor), no entidades completas.
- Una única conexión de escritura (mutex) y lecturas en `spawn_blocking`; transacciones para toda operación multi-fila (importaciones, ventas de lote).
- Búsqueda con retardo de 200 ms sobre `cards_fts`.

## 6. Fotografías

Ingestión (`photos.rs`):

1. Leer el archivo elegido, corregir orientación EXIF, reducir al lado mayor configurado (2.000 px por defecto).
2. Codificar a WebP (calidad configurable, 85 por defecto) y calcular SHA-256 del resultado.
3. Si el hash ya existe en `photos`, reutilizar la fila (no se escribe nada en disco).
4. Si no, escribir `photos/<2 primeros hex>/<hash>.webp`, generar `thumbs/…` de 320 px y registrar la fila.
5. Crear `photo_links`.

Borrado: al eliminar un enlace, si la foto queda sin enlaces se borran fila y archivos. «Regenerar miniaturas» y «Compactar base de datos» (`VACUUM`) son acciones de mantenimiento de Configuración. Nunca Base64 en SQLite.

## 7. Comandos Tauri (contrato con el frontend)

| Pantalla | Comandos |
|---|---|
| Dashboard | `dashboard_summary`, `value_series(months)`, `collections_progress(limit)`, `recent_cards(limit)`, `recent_activity(limit)` |
| Biblioteca | `cards_list(filters, sort, cursor, limit)`, `cards_count(filters)`, `cards_facets(filters)`, `search(query)` |
| Ficha | `card_get(id)`, `card_save`, `card_delete`, `copy_save`, `copy_dispose`, `photo_add(target, path, role)`, `photo_remove`, `custom_values_set`, `valuation_add`, `card_history(id)` |
| Colecciones | `collections_list(season)`, `collection_save`, `collection_delete` |
| Jugadores | `players_list(query, cursor)`, `player_get(id)`, `player_save` |
| Editoriales | `publishers_list`, `publisher_save`, `publishers_share` |
| Repetidas | `duplicates_list(filters, cursor)`, `duplicates_summary`, `copies_set_destination(ids, destination)` |
| Wantlist | `wantlist_list(priority)`, `wantlist_save`, `wantlist_fulfil(card_id, copy)` |
| Economía | `economy_summary(period)`, `economy_monthly(period)`, `transactions_list(kind, cursor)`, `transaction_save`, `top_value_cards(limit)` |
| Configuración | `settings_get`, `settings_set`, `storage_usage`, `data_dir_move(path)`, `db_compact`, `thumbs_rebuild`, `custom_fields_list`, `custom_field_save` |
| Copias | `backup_create(kind)`, `backup_list`, `backup_verify(path)`, `backup_restore(path, keep_current)`, `export_full(path)`, `export_tabular(path, format)`, `import_preview(path)`, `import_commit(mapping)` |

Las operaciones largas (copias, importaciones, regenerar miniaturas) emiten eventos de progreso y son cancelables. Todas las entradas se validan en Rust.

## 8. Copias de seguridad

**Formato `.ccbak`:** un ZIP con

```
manifest.json     # versión de app, versión de esquema, fecha, nº de fotos, y SHA-256 + tamaño de cada entrada
culecards.db      # instantánea consistente (VACUUM INTO o API de backup de SQLite, nunca copiar el archivo vivo)
photos/…          # originales; las miniaturas no se incluyen (se regeneran)
```

- **Manual** y **automática** (frecuencia y retención en `settings`; se comprueba al arrancar, sin servicio en segundo plano).
- **Antes de actualizar:** al arrancar, si la versión de esquema del binario es mayor que `user_version`, se crea una copia `Antes de actualizar` y después se aplican las migraciones dentro de una transacción.
- **Incremental de fotos (opcional):** como los archivos son inmutables y se nombran por hash, una copia puede referenciar las fotos ya presentes en la carpeta de destino y añadir solo las nuevas. Implementar primero la copia completa.

**Restauración (los datos actuales no se tocan hasta el paso 6):**

1. Extraer en `DATA_DIR/tmp/restore-<id>`.
2. Verificar SHA-256 y tamaño de cada entrada contra el manifiesto.
3. Abrir la base extraída y ejecutar `PRAGMA integrity_check` y `PRAGMA foreign_key_check`.
4. Comprobar que el esquema de la copia ≤ esquema de la app (si es menor, migrar la copia extraída).
5. Comprobar que cada fila de `photos` tiene su archivo y que hay espacio libre.
6. Opcional (por defecto sí): copia de los datos actuales. Cerrar la conexión, renombrar `culecards.db`/`photos` a `*.old`, mover los restaurados, reabrir, regenerar miniaturas, borrar `*.old`. Si algo falla, deshacer los renombrados.

**CSV / Excel:** exportación con hojas `cartas`, `ejemplares`, `transacciones`, `wantlist`. Importación con asistente: correspondencia de columnas → vista previa con validación y detección de duplicados (clave `colección + número + tipo`) → una sola transacción al confirmar.

## 9. Privacidad y funciones opcionales en línea

- Por defecto la app no abre ninguna conexión. Sin actualizador automático: las versiones nuevas se instalan ejecutando el nuevo instalador.
- «Precios de mercado» y «Reconocimiento con IA» son módulos desactivados, detrás de un ajuste explícito, que solo actúan por acción del usuario y cuyo fallo jamás bloquea la interfaz. Sus claves, si las hubiera, se guardan localmente. Dejar solo la interfaz (traits) en la primera versión.
- Fuentes tipográficas (Archivo, Inter) **empaquetadas en la app**, no cargadas desde Google Fonts como en el prototipo.

## 10. Instalación, actualización y modo portable

- `bundle.targets: ["nsis"]` → `CuleCards_x.y.z_x64-setup.exe`, instalación por usuario (sin administrador), acceso directo en escritorio y menú Inicio, icono propio en `src-tauri/icons` **(verificar claves de `bundle.windows.nsis`)**.
- WebView2: Windows 11 lo trae; para Windows 10 sin conexión, incrustar el instalador sin conexión **(verificar `webviewInstallMode`)**.
- **Actualizar** = instalar encima: el instalador sustituye binarios en la carpeta de programa y no toca `DATA_DIR`. Las migraciones corren en el primer arranque, tras la copia automática.
- **Desinstalar** no borra `DATA_DIR` salvo que el usuario marque expresamente la casilla de eliminar datos del desinstalador.
- **Portable:** ZIP con `CuleCards.exe` + `portable.flag`; datos en `.\data` (ver §3). Publicar ambos artefactos desde el mismo build.
- Sin firma de código el instalador mostrará el aviso de SmartScreen; es aceptable para uso privado.

## 11. Interfaz

Tokens del prototipo: fondo `#0B1020`, panel `#131A2E`, lateral `#111830`, borde `#232D4D`, texto `#EEF1F8`, secundario `#AEB8D0`, acento dorado `#F2C230`, granate `#A50044`, azul `#004D98`/`#5B8DEF`, positivo `#4CCB8F`, negativo `#FF9C8A`. Títulos en Archivo, texto en Inter. Ventana mínima 1100×700; la barra lateral se pliega por debajo de 900 px.

Las fotos reales sustituyen a los marcadores de color con iniciales; el marcador se conserva para cartas sin foto.

## 12. Orden de implementación sugerido

1. Esqueleto Tauri + React + Tailwind, `paths.rs`, conexión SQLite y migración 0001.
2. Catálogo: editoriales, colecciones, jugadores, cartas, ejemplares (CRUD) + Biblioteca paginada con filtros y búsqueda.
3. Fotografías: ingestión, deduplicado, miniaturas, ficha de carta.
4. Repetidas y Wantlist (vistas derivadas).
5. Economía: transacciones, valoraciones, instantáneas mensuales, Dashboard.
6. Copias de seguridad: crear, verificar, restaurar, automática, previa a migración.
7. Importación / exportación CSV y Excel; características personalizadas.
8. Empaquetado NSIS, modo portable, icono, pruebas con 10.000 cartas sintéticas (objetivo: página de biblioteca < 50 ms, memoria estable).
