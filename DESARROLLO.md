# CULÉ CARDS · Desarrollo

## Estado

Implementados los 8 pasos de `ARQUITECTURA.md` §12:

- Tauri 2 + React 19 + TypeScript + Tailwind 4, tipografías Archivo e Inter empaquetadas (sin Google Fonts).
- `paths.rs`: carpeta de datos instalada (`%APPDATA%\CuleCards`, o la de `bootstrap.json`) o portable (`portable.flag` junto al exe → `.\data`, incluida la carpeta de WebView2).
- SQLite (`rusqlite` bundled, WAL, claves foráneas) con la migración `0001_init.sql` mediante `rusqlite_migration` (`PRAGMA user_version`).
- CRUD de editoriales, colecciones, jugadores, cartas y ejemplares (alta, edición, baja y borrado), con historial por carta.
- Biblioteca con paginación keyset (60 por página, 3 órdenes), pestañas Todas / Las tengo / Repetidas / Me faltan, facetas por colección, editorial, tipo y estado, y búsqueda FTS5 sin tildes y por prefijo.
- Pantallas: Dashboard, Biblioteca, Ficha de carta, Colecciones, Jugadores, Editoriales, Repetidas, Wantlist, Economía, Copias de seguridad y Configuración.
- Instalador NSIS por usuario (sin administrador), en español, con icono propio.

Paso 3 (fotografías):

- Ingestión en Rust (`photos.rs`): decodificación con `image` 0.25 (JPG, PNG, WebP, BMP, TIFF, GIF), orientación EXIF aplicada, reducción al lado mayor configurado (2.000 px por defecto) y WebP **con pérdida** mediante el crate `webp` (libwebp), calidad 85 por defecto. El codificador WebP de `image` es solo sin pérdida, como se avisaba en la arquitectura.
- Nombre = SHA-256 del WebP resultante → `photos/ab/<hash>.webp`; miniatura `thumbs/ab/<hash>.webp` de 320 px de ancho (máx. 640 de alto). La misma foto en varias cartas usa un único archivo; al quitar el último enlace se borran fila y archivos (también al borrar cartas o ejemplares).
- Fotos de carta (anverso / reverso / detalle, portada elegible) y de ejemplar. Selector de archivos y arrastrar desde el Explorador. Procesado fuera del bloqueo de la base de datos.
- Protocolo de assets con ámbito limitado en tiempo de ejecución a `DATA_DIR/photos` y `DATA_DIR/thumbs`; los listados cargan solo miniaturas (`loading="lazy"`), el original solo en la ficha.
- Configuración: lado mayor, calidad, uso de disco, regenerar miniaturas y compactar la base de datos (`VACUUM`).

Paso 4 (Repetidas y Wantlist):

- Repetidas derivadas de los ejemplares activos (sin contadores almacenados). De cada carta se conserva un ejemplar principal —en colección y en mejor estado, con `ROW_NUMBER()`—; el resto son sobrantes. La ficha usa el mismo orden.
- Acciones en lote sobre los sobrantes: destino (venta / cambio / reservada / sin asignar), precio pedido por unidad y baja con historial. «Registrar venta o cambio» con importes queda para Economía (paso 5).
- Wantlist con prioridad, pago máximo, último precio visto y notas; desde la ficha («☆ Wantlist») o desde la pantalla (buscar entre las que faltan, o crear la carta). Al añadir un ejemplar de una carta buscada, sale sola de la wantlist.
- Exportación CSV de ambas listas (UTF-8 con BOM, separador `;`, coma decimal) para abrir en Excel en español.

Paso 5 (Economía):

- Transacciones de compra, venta y cambio (`commands/economy.rs`) con los ejemplares que entran (se crean) y los que salen (se dan de baja), en una sola transacción SQLite. El importe se reparte por ejemplar en `transaction_items` (coste de entrada o precio de salida): a partes iguales, o con coste explícito por ejemplar en las compras. Las compras sin cartas (sobres, cajas) cuentan como inversión.
- Edición de la cabecera (fecha, contraparte, concepto, importe y notas; un nuevo importe se vuelve a repartir) y borrado con opción de deshacer los movimientos de ejemplares.
- «Añadir ejemplar» y la primera copia de una carta nueva aceptan un coste opcional que registra la compra. Desde la ficha («Vender o cambiar») y desde Repetidas («Registrar venta o cambio») se abre el formulario con los ejemplares ya elegidos.
- Valoraciones por carta (la vigente es la de fecha más reciente) con historial en la ficha; columnas de coste y valor por ejemplar.
- Pantalla Economía: invertido, vendido, valor estimado y balance; barras de compras y ventas por mes (por año si el historial supera 36 meses); cartas de mayor valor con plusvalía; transacciones paginadas con filtro por tipo y periodo; exportación CSV.
- Dashboard: valor estimado e invertido, gráfico de valor de los últimos 12 meses y actividad con importes. `value_snapshots` guarda solo meses cerrados, calculados una vez con los datos tal como estaban al final de cada mes (ejemplares por fecha de adquisición y baja, valoraciones por fecha); el mes en curso se calcula en vivo. La serie empieza en el mes de la primera valoración.
- Colores de los gráficos comprobados para daltonismo y contraste sobre el fondo oscuro (azul `#5B8DEF`, dorado `#B48C18`); cada gráfico tiene tooltip y una tabla equivalente para lectores de pantalla.

Paso 6 (copias de seguridad, `commands/backup.rs`):

- Formato `.ccbak`: ZIP con `manifest.json` (formato, versión de app y de esquema, fecha, tipo, recuentos, y tamaño + SHA-256 de cada entrada), `culecards.db` (instantánea con `VACUUM INTO`, comprimida) y `photos/` (originales sin recomprimir; las miniaturas no se incluyen). Se escribe en `*.part` y se renombra al terminar. La base solo se bloquea durante la instantánea.
- Cada copia se verifica al crearla (se relee y se comprueba cada SHA-256); el resultado queda en un archivo `*.ccbak.verified` al lado.
- Verificación: hashes y tamaños contra el manifiesto, archivos no previstos, rutas válidas, `integrity_check` y `foreign_key_check`, versión de esquema, que cada foto de la base esté en la copia y espacio libre.
- Restauración según ARQUITECTURA §8: extracción comprobada en `tmp/restore-…`, migración de la copia si su esquema es anterior, copia previa opcional («Antes de restaurar»), cierre de la conexión, renombrado a `*.old`, intercambio y reapertura; si algo falla se deshacen los renombrados. Después se regeneran las miniaturas que falten y se borran las que sobran.
- Automática al abrir (diaria o semanal, se conservan las N últimas automáticas; solo si hay cartas), unos segundos después de arrancar y sin bloquear la ventana. Progreso por eventos `backup-progress` y cancelable.
- «Antes de actualizar»: al arrancar con una base de esquema anterior se crea la copia y después se migra. Para poder probarlo hay una migración real `0002_tx_items_index.sql` (índice para coste y destino de cada ejemplar); el esquema pasa a 2.
- Pantalla Copias: estado, lista con verificar/restaurar/borrar, panel de restauración con las comprobaciones, ajustes de la automática y carpeta de destino, y exportación completa a un archivo elegido (mismo formato).
- No implementado: la copia incremental de fotos (opcional en la arquitectura) y la copia «al cerrar la aplicación» del prototipo.

Paso 7 (importación / exportación y características personalizadas):

- Características personalizadas (`commands/custom.rs`): campos de carta o de ejemplar de tipo texto, número, sí/no o lista de opciones; nombre único por ámbito sin distinguir mayúsculas; no se puede cambiar el tipo ni el ámbito de un campo con valores ni quitar una opción en uso. Valores normalizados (número con punto, `true`/`false`). Se gestionan en Configuración y se editan en la ficha (carta) y en el diálogo del ejemplar.
- Migración `0003_custom_values_cleanup.sql`: triggers que borran los valores al borrar la carta o el ejemplar (también en cascada). Esquema 3.
- Exportar (`commands/io.rs`): Excel con hojas cartas, ejemplares, transacciones y wantlist (cabecera fija, filtros, importes con formato €, características como columnas), o un CSV por hoja junto al archivo elegido.
- Importar cartas desde .xlsx/.xls/.ods/.csv (CSV en UTF-8 o Windows-1252; separador detectado): correspondencia de columnas automática por nombre (incluidas las características), validación por fila con mensajes y número de fila, duplicados por colección + número + tipo (en la base y dentro del archivo), y una sola transacción al confirmar. Crea colecciones, editoriales y jugadores que falten; «Ejemplares» crea ejemplares (en las existentes, solo los que falten), «Coste» registra la compra y «Valor» una valoración. Opción de omitir o actualizar las existentes y de hacer una copia antes. Lo exportado se puede volver a importar sin duplicar nada.

Paso 8 (empaquetado y prueba de escala):

- `npm run release` (`scripts/release.ps1`) deja en `release/`: el instalador estándar (descarga WebView2 si falta), el instalador **sin conexión** con el runtime de WebView2 incluido para Windows 10 sin Internet (`src-tauri/tauri.offline.conf.json`, `webviewInstallMode: offlineInstaller`) y el **ZIP portable** (`CuleCards.exe` + `portable.flag` + `LEEME.txt`).
- Instalador NSIS por usuario, en español, con accesos en el menú Inicio y en el escritorio. Al desinstalar, la casilla «Eliminar también mi colección» borra `%APPDATA%\CuleCards` mediante el gancho `src-tauri/nsis/hooks.nsh` (el desinstalador de Tauri solo limpia la carpeta del identificador); sin marcarla, o al actualizar, los datos se conservan. Textos en `src-tauri/nsis/Spanish.nsh` (sin BOM: Tauri añade el suyo).
- Comprobado instalando de verdad: instalación silenciosa, arranque en modo instalado (datos en `%APPDATA%\CuleCards`), desinstalación silenciosa que conserva los datos y ZIP portable que no escribe nada fuera de su carpeta.
- Prueba con 10.000 cartas sintéticas (10.598 ejemplares, 896 jugadores, 6.055 valoraciones, 2.378 compras), importadas en 3,9 s:
  - Página de biblioteca (60 cartas): 2-9 ms en todos los órdenes, filtros, búsquedas y en la página 100 (objetivo < 50 ms). El paso de página en la interfaz, 16 ms de mediana.
  - Resto de consultas por debajo de 40 ms; las más lentas, las facetas (40 ms) y el resumen de repetidas (37 ms).
  - Exportar a Excel 0,3 s; copia de seguridad verificada 0,3 s.
  - Memoria estable tras 120 páginas y recorrer todas las pantallas (JS 11 → 4 MB tras liberar; total del proceso con WebView2 494 → 503 MB).

Evolutivo · portada de colección:

- Migración `0004_collection_cover.sql`: `collections.cover_photo_id` hacia `photos` (mismo almacenamiento, WebP, deduplicado por SHA-256 y miniatura que las fotos de cartas). Esquema 4; al actualizar desde una versión anterior se crea antes la copia «Antes de actualizar».
- Comandos `collection_set_cover(collectionId, path)` y `collection_remove_cover(collectionId)`. Una foto no se borra del disco mientras la use una carta, un ejemplar o una colección; al cambiar o quitar la portada, o al borrar la colección, se borra si queda sin usos.
- Interfaz: en Colecciones, la miniatura de cada tarjeta es un botón para añadir o cambiar la portada; en «Editar colección», vista previa con «Cambiar imagen…» y «Quitar»; en el Dashboard, la portada junto a cada colección en curso.
- Las portadas entran en las copias de seguridad y vuelven al restaurar.

Evolutivo · series y filtros de colecciones:

- Migración `0005_series.sql`: tabla `series` (nombre único sin distinguir mayúsculas) y `collections.series_id` (al quitar una serie, sus colecciones quedan «sin serie»). Esquema 5.
- Comandos `series_list`, `series_save` (alta y renombrado) y `series_delete`. El nombre de la serie forma parte de la búsqueda de cartas y se reindexa al renombrarla o quitarla.
- Formulario de colección: desplegable «Serie» (sin serie, las existentes o «＋ Nueva serie…») y botón «Gestionar series…»; el gestor también se abre con «Series…» en la página Colecciones (añadir, renombrar y quitar).
- Página Colecciones: filtros por editorial, serie (incluida «Sin serie»), temporada y estado (completadas al 100 % o en progreso), combinables y guardados en la dirección; «Quitar filtros» y recuento «N de M colecciones».
- Con varios diálogos abiertos, Escape cierra solo el de arriba.

Cambio respecto a la migración documentada: `cards_fts` lleva `contentless_delete=1` para poder borrar y reindexar filas de una tabla FTS5 sin contenido.

Evolutivo · buscador de colecciones:

- Buscador por nombre en Colecciones: sin tildes ni mayúsculas, todas las palabras deben aparecer en el nombre; se guarda en la dirección (`?q=`) junto a los demás filtros y «Quitar filtros» lo borra.

Evolutivo · navegación y formularios:

- Biblioteca: filtros, búsqueda, orden y vista se guardan en la dirección (`estado`, `q`, `temporada`, `coleccion`, `editorial`, `tipo`, `condicion`, `jugador`, `orden`, `vista`; los múltiples, repetidos) y la página, en el estado de la navegación. Al volver de una ficha se recupera todo, también el desplazamiento. El menú lateral abre la Biblioteca sin filtros.
- Filtro por temporada (`temporada`, de la más reciente a la más antigua) en lugar de la lista completa de colecciones; al elegir una temporada, o al llegar desde una colección, aparecen debajo las colecciones que corresponden.
- Facetas sin el tope de 50 opciones: se muestran las 10 primeras y las marcadas, con «Ver las N opciones».
- Dashboard: «Colecciones en curso» excluye las completas.
- Diálogos: si hay cambios sin guardar, cerrar con clic fuera, Escape o × pide confirmación («Cancelar» cierra directamente). `Modal` lo detecta solo; `dirty` permite indicarlo y `savedCount` darlo por guardado.

Evolutivo · informes (0.2.0):

- Pantalla Informes: progreso total, por temporada (al pulsar se abren sus colecciones) y «Qué completar primero», con las colecciones a las que menos les falta. Cálculos en `src/lib/report.ts`, sobre el tamaño oficial de cada colección (o las cartas creadas en la app, si no se conoce o son más).
- «Imprimir o guardar PDF…»: resumen, temporadas y cartas que faltan por colección, con el diálogo de impresión del sistema (`window.print` y reglas `@media print` en `index.css`). Comando `report_missing_cards`.
- Dashboard: «te faltan» cuenta también las cartas sin dar de alta. Sin compras, ventas ni valoraciones, el progreso por temporada sustituye a los importes y al gráfico de valor.

Evolutivo · colecciones (0.3.0):

- Alta rápida (`commands/quick.rs`, `components/QuickAdd.tsx`): crea muchas cartas de una colección a partir de un texto pegado (una por línea, separadas por comas o columnas de Excel), con vista previa. Las que ya existen no se tocan y, si alguna línea no se entiende, no se crea ninguna.
- «La tengo» desde la Biblioteca, carta a carta o seleccionando varias (`cards_obtain`), con «Deshacer» (`cards_obtain_undo`), que también devuelve las cartas a la wantlist con sus datos.
- Al abrir una colección: nombre y progreso en la cabecera, orden por número y aviso de las cartas sin dar de alta. El orden por número es natural (2, 10, 45-A, LE2, LE10): función SQL `natural_key`, registrada en `db::open_raw`.
- Filtro de colecciones: con una colección abierta y sin temporada elegida, solo las de su temporada. La temporada ya no se repite si forma parte del nombre.
- Pruebas de copias, restauración, importación y altas en lote, con carpetas temporales (`testutil.rs`): `cargo test --lib` en `src-tauri`.

Informes · temporadas (0.3.1):

- Al pulsar una temporada en Informes o en el Dashboard se abre Colecciones solo con las de esa temporada y el mismo recuento en la cabecera. Antes se abría la Biblioteca en «Me faltan», donde no salían ni las que tienes ni las que faltan por dar de alta.

## Requisitos

Node 20+, Rust estable (1.77 es demasiado antiguo: `rustup update`), Visual Studio 2022 Build Tools con «Desarrollo para el escritorio con C++» y el SDK de Windows, y WebView2.

## Comandos

```bash
npm install
npm run tauri dev      # app en modo desarrollo con recarga en caliente
npm run tauri build    # src-tauri/target/release/CuleCards.exe + instalador NSIS
npm run release        # release/: instalador, instalador sin conexión y ZIP portable
```

`npm run release -- -SinOffline` omite el instalador sin conexión (unos 210 MB).

Portable: descomprime el ZIP, o copia `CuleCards.exe` a una carpeta y crea junto a él un archivo vacío `portable.flag`.

## Sin probar a mano

- Los diálogos del sistema para elegir archivos y carpetas (fotos, CSV, copias, importación, exportación) y arrastrar fotos desde el Explorador. Los comandos que hay detrás sí están probados.
- La casilla del desinstalador que borra los datos (solo existe en el desinstalador con ventana).
- El instalador sin conexión en un Windows 10 sin WebView2.

## Ideas para más adelante

- Filtrar la Biblioteca por características personalizadas.
- Copia incremental de fotos y copia al cerrar la aplicación.
- Mover la carpeta de datos desde Configuración (`bootstrap.json` ya está soportado al arrancar).
