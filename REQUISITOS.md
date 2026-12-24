# CULÉ CARDS · Requisitos del proyecto

## REQUISITO ARQUITECTÓNICO PRIORITARIO: APLICACIÓN DE ESCRITORIO LOCAL

CULÉ CARDS NO será un SaaS, ni una aplicación web alojada en Internet.
Será una aplicación privada de escritorio para Windows, completamente funcional sin conexión a Internet.

## 1. Objetivo

Quiero poder instalar CULÉ CARDS en mi ordenador mediante un ejecutable Windows (.exe).
Toda la información debe permanecer en mi ordenador:

- Cartas.
- Ejemplares.
- Colecciones.
- Jugadores.
- Editoriales.
- Fotografías.
- Características personalizadas.
- Transacciones.
- Valoraciones.
- Configuración.
- Historial.

No debe existir dependencia de servidores externos, servicios cloud, bases de datos remotas ni suscripciones.

## 2. Tecnología objetivo

- Tauri 2 para escritorio.
- React para interfaz.
- TypeScript para lógica.
- SQLite para almacenamiento.
- Tailwind CSS para estilos.
- Backend local en Rust.
- Migraciones versionadas de base de datos.

La aplicación debe poder compilarse como instalador de Windows (.exe).

## 3. Almacenamiento

Toda la información debe almacenarse localmente.
Utilizar SQLite para almacenar:

- Entidades.
- Relaciones.
- Inventario.
- Datos económicos.
- Características personalizadas.
- Historial.
- Configuración.

Las imágenes deben almacenarse como archivos independientes, no como Base64 dentro de SQLite.
Utilizar WebP o JPEG optimizado para fotografías.
Crear miniaturas para las vistas de cuadrícula y listados, evitando cargar imágenes originales innecesariamente.
La aplicación debe utilizar rutas relativas o una ruta de datos configurable, sin depender de rutas absolutas del desarrollador.

## 4. Optimización

Priorizar un consumo reducido de memoria y almacenamiento.

- No duplicar fotografías innecesariamente.
- No almacenar información redundante.
- Utilizar relaciones entre entidades.
- Crear índices para búsquedas frecuentes.
- Implementar paginación en listados grandes.
- Cargar fotografías bajo demanda.
- Utilizar miniaturas.
- Evitar consultas innecesarias.
- Mantener la interfaz fluida con miles de cartas.
- No cargar toda la colección simultáneamente en memoria.

## 5. Privacidad y funcionamiento offline

La aplicación debe:

- Funcionar sin Internet.
- No enviar datos a terceros.
- No incorporar telemetría.
- No utilizar analítica externa.
- No necesitar autenticación online.
- No utilizar APIs externas obligatorias.
- No almacenar información en la nube.
- No depender de servicios de terceros para abrir o consultar la colección.

Las funcionalidades que necesiten Internet, como consultar precios de mercado o reconocer cartas mediante IA externa, serán opcionales y nunca bloquearán el funcionamiento local.

## 6. Copias de seguridad

- Copia de seguridad manual.
- Copia de seguridad automática configurable.
- Exportación completa de la colección.
- Restauración desde una copia.
- Exportación CSV/Excel.
- Importación CSV/Excel.

La copia completa debe incluir la base de datos y las fotografías.
Las operaciones de restauración deben comprobar la integridad de los archivos antes de sustituir los datos existentes.

## 7. Instalación y actualizaciones

- Ejecutable instalable de Windows.
- Acceso directo al escritorio.
- Icono propio.
- Instalación sencilla.
- Desinstalación segura.
- Actualizaciones que no eliminen los datos.
- Opción de realizar backups antes de actualizar.

Preparar también una modalidad portable opcional.

## 8. Restricciones

No introducir:

- Firebase.
- Supabase.
- MongoDB Atlas.
- PostgreSQL remoto.
- Servicios cloud obligatorios.
- Backend alojado.
- Dependencias de pago.
- Sistemas de suscripción.

No sacrificar la calidad visual ni las funcionalidades por utilizar una arquitectura local.

## 9. Diseño

Aplicación de escritorio con:

- Navegación lateral.
- Dashboard.
- Biblioteca.
- Fichas de cartas.
- Gestión de colecciones.
- Jugadores.
- Editoriales.
- Repetidas.
- Wantlist.
- Economía.
- Configuración.
- Gestión de backups.
