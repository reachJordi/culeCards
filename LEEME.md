# CULÉ CARDS · Paquete de traspaso

Todo lo necesario para continuar el proyecto en otro ordenador. Estado: **diseño terminado, implementación sin empezar** (no hay código de la aplicación).

## Contenido

| Archivo | Qué es |
|---|---|
| `REQUISITOS.md` | Los requisitos originales del proyecto. |
| `ARQUITECTURA.md` | Referencia técnica: esquema SQLite, carpeta de datos, fotografías, comandos, copias de seguridad, instalación y orden de implementación en 8 pasos. |
| `prototipo/` | Fuentes del prototipo visual: 11 pantallas más la navegación lateral. |
| `LEEME.md` | Este archivo. |

### Sobre el prototipo

Los archivos `prototipo/*.dc.html` son las fuentes de un lienzo de diseño de Claude y **no se ven bien abriéndolos directamente en un navegador**: dependen del visor del lienzo. Sirven como referencia exacta de estructura, textos, colores y medidas (todo el marcado y los estilos están en línea y son legibles).

Para verlo renderizado: https://claude.ai/artifact/XoK5VuWCv3ZFcqXkpF26ri — es privado y está en la cuenta donde se creó; desde otra cuenta hay que compartirlo antes desde el menú Compartir de la página.

Pantallas: `Main` (Dashboard), `Biblioteca`, `Carta` (ficha), `Colecciones`, `Jugadores`, `Editoriales`, `Repetidas`, `Wantlist`, `Economia`, `Configuracion`, `Backups`, y `Sidebar` (componente de navegación).

## Requisitos previos en el ordenador nuevo (Windows)

1. **Node.js** 20 o superior (con npm).
2. **Rust** (rustup): `winget install Rustlang.Rustup`
3. **Herramientas de compilación de C++ de Microsoft** (Visual Studio Build Tools con «Desarrollo para el escritorio con C++») y el SDK de Windows.
4. **WebView2** (incluido en Windows 11).
5. Git (recomendable).

## Cómo continuar con Claude Code

1. Descomprime este zip en una carpeta, por ejemplo `cule-cards`.
2. Abre Claude Code en esa carpeta.
3. Pega este encargo:

> Lee `REQUISITOS.md`, `ARQUITECTURA.md` y los archivos de `prototipo/`. Implementa CULÉ CARDS siguiendo el orden de la sección 12 de `ARQUITECTURA.md`. Empieza por los pasos 1 y 2: esqueleto Tauri 2 + React + TypeScript + Tailwind, resolución de la carpeta de datos, conexión SQLite con la migración 0001, CRUD de editoriales, colecciones, jugadores, cartas y ejemplares, y la Biblioteca paginada con filtros y búsqueda. Reproduce el diseño del prototipo (tokens en la sección 11). Antes de escribir código, verifica contra la documentación actual los puntos marcados «(verificar)». Compila y prueba la aplicación antes de dar cada paso por terminado, y para al acabar el paso 2 para que yo lo revise.

Después, un paso por sesión (3 a 8), pidiendo cada vez que compile y pruebe antes de terminar.

## Decisiones ya tomadas

- Aplicación 100 % local: sin red en el arranque, sin telemetría, sin cuenta, sin actualizador automático (las versiones nuevas se instalan con el instalador).
- Importes en céntimos; fechas ISO 8601; las repetidas, el progreso y los totales se derivan, no se almacenan.
- Fotografías como archivos WebP nombrados por su SHA-256, con miniatura de 320 px; nunca Base64 en la base de datos.
- Copias en un archivo `.ccbak` (ZIP con manifiesto y hashes); la restauración verifica todo antes de sustituir los datos.
- Instalador NSIS por usuario y modalidad portable con `portable.flag`.
- Tema oscuro con granate, azul y dorado; sin escudo ni marcas oficiales; tipografías Archivo e Inter empaquetadas en la aplicación.

## Pendiente de verificar

- Los detalles de Tauri 2 y de crates marcados «(verificar)» en `ARQUITECTURA.md`; el más relevante es el codificador WebP con pérdida.
- El SQL de la migración no se ha ejecutado todavía.
- El prototipo no se ha revisado visualmente pantalla a pantalla.
