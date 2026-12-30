# Culé Cards

Aplicación de escritorio para Windows con la que gestionar una colección de cartas del Barça: qué cartas tienes, cuáles te faltan, cuáles tienes repetidas y cuánto has gastado.

Funciona **sin conexión y sin cuenta**: la base de datos, las fotos y las copias se guardan en tu ordenador. No envía datos ni usa telemetría.

![Dashboard con el progreso por temporada y las colecciones en curso](docs/capturas/dashboard.png)

## Capturas

Todas usan una colección de demostración con nombres inventados.

**Biblioteca**, filtrada por temporada:

![Biblioteca con los filtros a la izquierda y las cartas en cuadrícula](docs/capturas/biblioteca.png)

**Colecciones**, con el progreso de cada una:

![Tarjetas de colecciones con su porcentaje y las cartas que faltan](docs/capturas/colecciones.png)

**Informes**, con lo que falta por temporada y qué completar primero:

![Informe de progreso por temporada y colecciones más cerca de completarse](docs/capturas/informes.png)

## Instalar

**Requisitos:** Windows 10 u 11 de 64 bits y WebView2 (Windows 11 ya lo incluye; en Windows 10, el instalador lo descarga si falta).

1. Descarga `CuleCards_<versión>_x64-setup.exe` de la [última versión publicada](https://github.com/reachJordi/culeCards/releases/latest). Mientras el repositorio sea privado, hay que iniciar sesión en GitHub con una cuenta que tenga acceso. También puedes [generarlo](#generar-el-instalador).
2. Si ya usas Culé Cards, **ciérrala**.
3. Abre el instalador y sigue los pasos. No necesita permisos de administrador.
4. Como el instalador no está firmado, Windows puede mostrar «Windows protegió su PC». Si lo has generado tú o viene de alguien de confianza, pulsa **Más información → Ejecutar de todas formas**.
5. Abre **Culé Cards** desde el escritorio o el menú Inicio.

### Actualizar sin perder la colección

- Haz antes una copia desde **Copias de seguridad → Crear copia ahora**.
- Instala la versión nueva **encima**, sin desinstalar la anterior. Si el instalador pregunta, elige reinstalar.
- No marques nunca **«Eliminar también mi colección»** al desinstalar, salvo que quieras borrarla.

Los datos están en `%APPDATA%\CuleCards`, separados del programa. Si una versión cambia el formato de la base de datos, la app intenta crear una copia antes de convertirla.

### Versión portable

Descarga `CuleCards_<versión>_x64-portable.zip` de la misma página y descomprímelo donde quieras (por ejemplo, en un USB) y abre `CuleCards.exe`. Los datos se guardan en la carpeta `data`, junto al programa. No borres `portable.flag`: es lo que activa este modo.

## Primeros pasos

1. En **Colecciones**, crea una colección con su editorial, temporada y número total de cartas.
2. En **Biblioteca**, pulsa **+ Añadir carta**. «Guardar y añadir otra» agiliza el alta de varias seguidas.
3. Si ya tienes la lista en Excel o CSV, impórtala desde **Copias de seguridad**.
4. En **Copias de seguridad**, activa la copia automática y elige una carpeta en otro disco o sincronizada.

## Qué incluye

- **Dashboard:** resumen de la colección, progreso por temporada o evolución del valor, colecciones en curso y actividad reciente.
- **Biblioteca:** cuadrícula o lista, búsqueda sin tildes y filtros por situación, temporada, editorial, tipo y estado. Al elegir una temporada se puede afinar por colección. Al volver de una carta se conservan los filtros, la página y la posición.
- **Ficha de carta:** fotos, ejemplares con estado y ubicación, valoraciones e historial.
- **Colecciones:** portadas, series, buscador, filtros y progreso.
- **Jugadores y editoriales:** catálogo con las cartas asociadas.
- **Repetidas:** separa los sobrantes y permite asignarles destino y precio en lote.
- **Wantlist:** cartas buscadas, con prioridad y precio máximo.
- **Alta rápida:** pega una lista de números y nombres, o las columnas de Excel, y crea todas las cartas de una colección de una vez, con vista previa.
- **Marcar «La tengo»:** desde la Biblioteca, carta a carta o seleccionando varias, con opción de deshacer.
- **Informes:** progreso por temporada, colecciones a las que menos les falta e informe para imprimir o guardar en PDF con las cartas pendientes.
- **Economía:** compras, ventas y cambios, gráficos por periodo y cartas de mayor valor.
- **Características personalizadas:** campos propios para cartas y ejemplares.
- **Importar y exportar:** Excel y CSV, con validación y control de duplicados.
- **Copias de seguridad:** manuales y automáticas, con verificación y restauración.
- **Formularios protegidos:** avisan antes de cerrarse por accidente con cambios sin guardar.

El detalle de cada cambio está en [DESARROLLO.md](DESARROLLO.md).

## Desarrollo

Hecha con Tauri 2, Rust, SQLite, React 19, TypeScript y Tailwind CSS 4.

**Necesitas:** Node.js 20 o superior, Rust estable, Visual Studio Build Tools con «Desarrollo para el escritorio con C++», el SDK de Windows y WebView2.

```powershell
git clone https://github.com/reachJordi/culeCards.git
cd culeCards
npm install
npm run tauri dev
```

La versión de desarrollo usa la misma carpeta de datos que la instalada: haz una copia antes de probar cambios.

### Generar el instalador

```powershell
npm run release -- -SinOffline
```

El instalador y el ZIP portable quedan en `release/`. Sin `-SinOffline` se genera además un instalador de unos 300 MB con WebView2 incluido, para equipos con Windows 10 sin Internet.

### Comprobaciones

```powershell
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
```

### Estructura

| Ruta | Contenido |
|---|---|
| `src/` | Interfaz (React) |
| `src-tauri/src/` | Lógica local (Rust) |
| `src-tauri/migrations/` | Versiones del esquema de la base de datos |
| `scripts/` | Generación de instaladores |
| `docs/capturas/` | Imágenes de este README, con datos ficticios |
| `prototipo/` | Diseño original de las pantallas |

Más documentación: [REQUISITOS.md](REQUISITOS.md) y [ARQUITECTURA.md](ARQUITECTURA.md). [LEEME.md](LEEME.md) es el documento de traspaso inicial y se conserva como referencia histórica.

No subas al repositorio bases de datos, copias `.ccbak`, fotos de la colección ni contraseñas. `.gitignore` ya excluye las bases de datos, las copias y los archivos de claves más comunes.
