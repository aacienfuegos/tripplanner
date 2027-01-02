# Técnico

Versiones, comandos, estructura del monorepo, patrones de Next.js, Prisma, shadcn y NativeWind, y
cómo añadir una sección nueva: todo eso está en `CLAUDE.md` y no se repite aquí. Este documento
recoge solo lo que no está allí y sale del código.

## Límites y restricciones

- **Android no funciona en web.** `expo-sqlite` no se puede usar en el navegador (motivo en
  `CLAUDE.md`, sección ANDROID). No existe ningún fichero `.web.*` en `apps/android` ni
  comprobación de `Platform.OS === "web"` en `app/` ni `src/`: el layout llama a `initDatabase()`
  sin distinguir plataforma.
- **React fijado.** `react` y `react-dom` van a versión exacta en `dependencies` y `overrides` del
  `package.json` raíz; cambiarlos rompe el renderer de React Native (`CLAUDE.md`, "Nota crítica").
- **Módulos nativos de Android.** Las versiones de gesture-handler, reanimated, webview,
  async-storage, screens y safe-area-context las fija el SDK de Expo, no Dependabot (`CLAUDE.md`,
  sección ANDROID).
- **R8 apagado en Android.** El SDK 58 de Expo activa R8 en las compilaciones de release, que quita el
  código Java y Kotlin que cree que no se usa y puede romper lo que se carga por reflexión.
  `apps/android/app.config.ts` lo deja apagado (`android.enableMinifyInReleaseBuilds=false` en el
  `gradle.properties` que genera `expo prebuild`), como estaba hasta el SDK 57, y `compilar.sh` falla
  si no lo está. Activarlo es un cambio aparte: reduce la APK, pero exige probar la compra con Google
  Play.
- **CSP con nonce en la web.** `apps/web/src/proxy.ts` genera un nonce por petición y fija la
  cabecera `Content-Security-Policy`: scripts con nonce y `strict-dynamic` (más `unsafe-eval` solo
  fuera de producción), estilos `unsafe-inline`, imágenes de cualquier origen `https:`,
  `connect-src` limitado al propio origen y a los dos orígenes de teselas del mapa, workers `blob:`
  y `frame-ancestors 'none'`. Un recurso externo nuevo que haga peticiones desde el navegador
  exige tocar `buildCsp` en ese fichero.
- **El proxy no cubre `/api` ni `/.well-known`.** Su `matcher` excluye `/api`, `/.well-known`,
  `_next/static`, `_next/image` y `favicon.ico` (`apps/web/src/proxy.ts`); cada ruta de `apps/web/src/app/api/` hace su propia
  comprobación (ver `docs/datos.md`, "Autenticación").
- **Polyfills de `Intl` en Android.** `Intl.DisplayNames` e `Intl.Locale` se cargan con
  `@formatjs` al arrancar (`apps/android/app/_layout.tsx`) porque Hermes no los trae.
- **Datos de prueba en Android.** En desarrollo (`__DEV__`) se vuelve a sembrar un dataset en cada
  arranque (`apps/android/app/_layout.tsx`, `apps/android/src/db/seed.ts`). En las APK de develop
  no se siembra al arrancar: se cargan a mano desde Ajustes ("Cargar datos de prueba", que borra
  antes todos los datos). Por ese botón el dataset va en el bundle de todas las builds de release,
  también las de `main` y las de Play; son datos inventados, sin secretos, y el borrado solo se
  alcanza desde ese botón, que solo se pinta en develop (`apps/android/src/lib/dev-tools.ts`).
- **La imagen de ejecución no lleva toolchain.** En `apps/web/Dockerfile`, `python3`, `make` y `g++`
  solo están en `base`, para las etapas de build (`builder` y `prod-deps`); `runner` sale de
  `runtime-base`, sin ellos, y carga `better-sqlite3` y `sharp` durante el build para que un addon
  roto pare el build y no el arranque. La capa de `apk upgrade` de `runtime-base` se reconstruye en
  cada build (`no-cache-filters` en los workflows de deploy) para que los arreglos de Alpine entren
  sin esperar a una imagen base nueva. No se debe volver a poner `runner` sobre `base`. La imagen
  base (`node:26-alpine`) va fijada por digest en los dos `FROM` y la sube Dependabot (ecosistema
  `docker`, a `develop`); `no-cache-filters` sigue reconstruyendo la capa de `apk upgrade`.
- **La imagen de ejecución solo lleva `dependencies`.** `prod-deps` instala con `npm ci --omit=dev`,
  así que lo que solo usan el build o una CLI de desarrollo va en `devDependencies` de
  `apps/web/package.json`. `shadcn` es una de esas CLI: en `dependencies` metía en la imagen su
  árbol (`@modelcontextprotocol/sdk`, `express`, `body-parser`), que el gate de Trivy acaba
  encontrando con CVE (#393).
- **La imagen lleva dentro el motor de migraciones de Prisma.** Lo baja el script de instalación de
  `@prisma/engines` durante el build. npm 12, el de la imagen, solo ejecuta los scripts de las versiones
  apuntadas en `allowScripts` (`package.json` raíz): **al subir Prisma, `esbuild` o `unrs-resolver` hay que
  subir también ahí la versión**, también en los PR de Dependabot. Si no, `npm ci --strict-allow-scripts`
  para el build. `better-sqlite3` va denegado porque su paquete ya trae el binario compilado.
  `scripts/comprobar-migraciones.sh <imagen>` aplica las migraciones a una base vacía sin salida a
  internet; corre en cada PR (`ci.yml`), antes de publicar staging y en `.github/actions/probar-imagen/`.
- **Los ficheros de Diving Log se leen en otro proceso.** Uno manipulado puede bloquear SQLite o
  agotar la memoria, y `better-sqlite3` es síncrono. `apps/web/src/lib/divinglog-reader.ts` arranca
  `apps/web/workers/divinglog-reader.mjs` sin shell ni variables de entorno, con 256 MB de memoria de
  JavaScript, y lo mata a los 10 segundos o a los 64 MB de salida. Lee de uno en uno en todo el
  servidor, con una cola de 5. Solo admite tablas normales, sin columnas generadas, y pide cada texto
  solo si no pasa del máximo. Lo que impide que el fichero ejecute SQL propio es esa comprobación
  (`checkTable`): `trusted_schema = OFF` no basta, porque corta una vista que busque en FTS5 con
  `MATCH`, pero no con `ft = '…'` ni con `ft('…')`. El `Dockerfile` copia `workers/` y ejecuta
  `workers/check-divinglog-reader.mjs` durante el build: si falta el fichero o el addon, el build
  para. Las tablas y columnas están en `workers/divinglog-tables.mjs`; `workers/` es JavaScript
  plano y no puede importar nada de `src/`.
- **El gate de `npm audit` necesita red.** `scripts/npm-audit.mjs` cruza cada entrada del lockfile
  que no es un workspace con su manifiesto de `registry.npmjs.org` (aristas y `hasInstallScript`),
  porque `npm ci` monta el árbol con lo que dice el lockfile. Si el registry no responde, falla
  cerrado (#430). Las entradas `inBundle`, que npm escribe sin `resolved` ni `integrity`, se
  comprueban contra el tarball de su paquete padre: el gate lo descarga, lo verifica con la
  `integrity` del padre y exige que cada una esté dentro con su `name`, su `version` y sus aristas.
  El gate solo ve los empaquetados que lista el lockfile: lo que trae un tarball sin entrada en el
  lockfile lo instala npm sin que el gate ni `npm audit` lo vean.
- **La compra del Pro se comprueba solo en el móvil.** Sub no tiene servidor: el Pro sale de
  `getAvailablePurchases` de Google Play (`apps/android/src/contexts/ProContext.tsx`), sin validar
  el token de compra con la API de Google, y se guarda en AsyncStorage para seguir con Pro sin
  conexión. En un móvil rooteado o con un APK modificado ese estado se puede falsear: está
  aceptado en los requisitos de CIE-1354. La consulta a Play es lo único que lo cambia: un error
  de conexión deja el guardado. Las compras pagadas que Play aún no tiene confirmadas se confirman
  (`finishTransaction`) en cada consulta, porque Play reembolsa sola a los tres días la que no se
  confirma.
- **Formato de la copia de seguridad de Android.** Fichero `.tpcopia` cifrado con la contraseña del
  usuario (AES-256-GCM, clave por scrypt de `@noble/hashes`), con un tope de 64 MiB
  (`MAX_BACKUP_BYTES`) que se comprueba antes de leerlo; formato en `docs/datos.md`, "Copia de
  seguridad". No hace ninguna llamada de red: se guarda en una carpeta del selector del sistema
  (`expo-file-system`) o se pasa a la hoja de compartir de Android (`expo-sharing`), cuyo temporal
  se escribe ya cifrado en la caché y se borra al cerrarse la hoja o en el siguiente arranque. El
  scrypt corre en JavaScript (Hermes, sin JIT); cuánto tarda en un móvil real está sin medir.
  Dependencias de Android que añade: `@noble/hashes` 2.x (sin dependencias ni código nativo),
  `expo-file-system` (ya venía con `expo`; pasa a directa) y `expo-sharing`.

## Capa de servicio

Las escrituras de viajes, de sus secciones y de buceo están en `apps/web/src/lib/services/`, un
fichero por área, con `import "server-only"`. Las server actions de `apps/web/src/actions/` son una
capa fina: parsean el formulario con su esquema de `apps/web/src/lib/schemas.ts`, lo convierten a la
entrada tipada y llaman al servicio con el actor web. Las herramientas MCP del acceso de agentes
usan la misma capa con el actor de agente (ver "Servidor MCP").

- **Entrada tipada**: `apps/web/src/lib/agent-schemas.ts`, con números, booleanos y fechas locales
  (`YYYY-MM-DD` o `YYYY-MM-DDTHH:mm`, como los formularios), los mismos obligatorios y enums que los
  formularios, `http` o `https` en los enlaces y límites de 200 caracteres en textos cortos, 5000
  en notas y descripciones, 2048 en URL y 100 elementos en listas. No llevan valores por defecto:
  al crear se usan los de la base de datos.
- **Edición parcial**: lo que no llega en la entrada no se escribe (Prisma omite los `undefined`).
  Cada campo se valida con su esquema y ninguno depende de otro, así que el resultado completo es
  válido. Solo se lee lo guardado cuando un efecto lo necesita: importe y moneda de un gasto,
  dirección de un sitio, día y hora de una inmersión.
- **Errores** (`apps/web/src/lib/services/errors.ts`): `NotFoundError`, `InputError` (campo y
  motivo), `DuplicateError` (el existente), `LimitError`, `ScopeError` y `ConflictError` (lo
  vinculado que impide a un agente borrar). Un P2025 de Prisma se convierte en `NotFoundError`.
- **Efectos**: los servicios hacen lo que hacían las acciones: geocodificar alojamientos,
  actividades y sitios, convertir gastos a la moneda del viaje y recalcularlos al cambiarla,
  reordenar destinos, renumerar inmersiones, desmarcar el equipaje que cambia de maleta y
  `revalidatePath`. Con un agente, el equipaje va a "Sin maleta" y su edición no cambia la maleta.
- **Duplicados**: los criterios por tipo de elemento son funciones puras en
  `apps/web/src/lib/duplicates.ts`; `checkDuplicates` de la importación IA usa las de sus seis
  secciones, y las herramientas de crear de los agentes, todas
  (`apps/web/src/lib/services/agent-duplicates.ts`). La web no busca duplicados al crear.
  Los nombres se comparan con `isFuzzyMatch` (`apps/web/src/lib/fuzzy-match.ts`, copiada en
  `apps/android/src/db/import.ts`): si los dos llevan números y no son los mismos, son distintos.
- **Registro y marca** (`apps/web/src/lib/services/audit.ts`): con un agente, la escritura y su
  entrada de `AgentAuditEntry` van en una transacción interactiva; en una edición, la entrada
  guarda los campos que cambian con su valor de antes y de después, sin los que deriva el propio
  servicio (coordenadas, conversión, número de inmersión, orden). La web escribe sin transacción,
  como antes, y pone `agentGrantId` a `null` en todo lo que toca, interruptores incluidos. Cada
  escritura de agente borra las entradas del usuario de más de 90 días, sin proceso programado.
- **Tests**: los de servicios usan `apps/web/src/__tests__/helpers/fake-service-db.ts`, una base
  en memoria con dos usuarios, y corren cada caso como los dos. Vitest resuelve `server-only` a
  un módulo vacío (`apps/web/vitest.config.ts`), como hace Next en el servidor.

## Servidor de autorización OAuth

El flujo y los modelos están en `docs/datos.md`, "Acceso de agentes (OAuth)". Aquí, lo que
condiciona el despliegue y el mantenimiento (`apps/web/src/lib/oauth/`).

- **Emisor.** Es `AUTH_URL`, que tiene que ser `https`; el recurso, `${AUTH_URL}/api/mcp`. El
  emisor nunca sale de la cabecera `Host`. Sin `AUTH_URL` o con una que no sea `https`, las rutas
  de OAuth responden 503, `/oauth/authorize` lo dice y `/profile/agents` avisa de que no está
  configurado; en local (`http://localhost`) queda apagado. Un token está ligado al recurso:
  si cambia el dominio, hay que volver a autorizar.
- **Tokens.** 32 bytes de `crypto.randomBytes` con prefijo (`tpac_`, `tpat_`, `tprt_`) para que los
  detecte el escaneo de secretos. En la base de datos solo va su SHA-256, que se calcula antes de
  cualquier consulta. La única comparación directa de un secreto es la del `code_verifier`, en
  tiempo constante (`apps/web/src/lib/timing-safe.ts`).
- **Límites de uso** (`apps/web/src/lib/rate-limit.ts`): ventana deslizante en memoria sobre
  `BoundedCache`. `/api/oauth/token`: 20 por minuto e IP, con todas las peticiones, y 60 por
  minuto y cliente, contando solo las fallidas y mirado después de comprobar la credencial, así
  que un código o un refresco válidos nunca reciben 429 por el cliente. `/api/oauth/revoke`: 20
  por minuto e IP, antes de leer el cuerpo. `/oauth/authorize`: 30 por minuto e IP. La IP sale de
  `CF-Connecting-IP` y, si falta, de `X-Real-IP`; las IPv6 cuentan por su `/64`. `/api/oauth/device`:
  10 por minuto e IP. Escribir un código en `/oauth/device`: 5 fallos cada 10 minutos y usuario. Valen para el contenedor único de hoy: se
  reinician con él y, con varias réplicas, habría que moverlos a la base de datos.
- **Salida a Internet nueva: CIMD** (`apps/web/src/lib/oauth/cimd.ts`). Un `client_id` con forma de
  URL `https` hace que el servidor descargue ese documento, con `node:https`: solo el puerto 443,
  sin seguir redirecciones, 5 segundos y 64 KB como máximo, `application/json`. Un `lookup` propio
  comprueba todas las direcciones de la resolución y rechaza la conexión si alguna no es unicast
  global (rangos de uso especial de IANA en un `BlockList`); la conexión va a esas mismas
  direcciones. Una IP literal pasa por la misma lista antes de conectar, porque Node no llama al
  `lookup` para ella. `::ffff:0:0/96` va en un `BlockList` aparte, solo para IPv6: en el mismo
  `BlockList`, Node compara con él todas las IPv4. El documento se guarda en `OAuthClient` y se
  vuelve a descargar pasadas 24 horas.
- **Logs.** Las rutas de OAuth no registran cabeceras, cuerpos, URL con query ni valores de token
  o código, tampoco los inválidos. Un error inesperado se registra con su clase
  (`[oauth/token] server_error`), no con su mensaje.
- **Flujo de dispositivo** (RFC 8628, `apps/web/src/lib/oauth/device.ts`). Un solo cliente público,
  `tripplanner-divelog-sync`, para todos los programas y usuarios. Su permiso, `dives:import`, no está
  en `SCOPES` ni en los metadatos, para que ningún cliente MCP lo pida, y sus tokens van ligados a
  `${AUTH_URL}/api/dives/sync`: no valen en `/api/mcp`, ni los del MCP allí. `authorization_pending` y
  `slow_down` no cuentan como fallos del cliente, que es compartido. Hay como mucho 1000 códigos
  vivos: el siguiente quita el más antiguo que nadie haya escrito.
- **Metadatos.** Se escriben a mano en `apps/web/src/lib/oauth/config.ts`. Del SDK de MCP, el
  servidor de autorización no usa nada.

## Sincronización de Diving Log

`POST /api/dives/sync` recibe el fichero SQLite en crudo (`application/octet-stream`) con el token de
un programa conectado (`apps/web/src/app/api/dives/sync/route.ts`).

- **Límites.** 12 subidas por hora y usuario, una importación a la vez en todo el servidor, 50 MB y 60
  segundos para recibirlo. Va a un directorio temporal propio que se borra siempre.
- **Respuesta.** `{ imported, existing, pending, deferred, discarded }`, cada uno con `dives`, `sites`,
  `certifications` y `trips`. `pending` son las filas del fichero que esperan al usuario, también de
  subidas anteriores; `deferred`, las que no han cabido y entrarán en la siguiente. Un viaje del que no
  ha entrado ninguna inmersión no se cuenta.
- **Errores.** 400 (`empty_file`, `unrecognized_file`, `empty_payload`, `limit_exceeded` con `limit`),
  401, 403 (`Origin` ajeno), 408, 413, 415 y 429 con `Retry-After`. En los logs, solo la clase.
- **Topes** (`SYNC_LIMITS` en `apps/web/src/lib/services/dive-sync.ts`). Por subida, 1.000.000 de
  muestras de perfil nuevas, contadas antes de decodificarlas: las inmersiones que no caben quedan en
  `deferred`. Por usuario, 5.000.000 de muestras, 10.000 inmersiones, 5.000 sitios y 500
  certificaciones importadas, y 500 pendientes; solo dan error si la subida añade algo. Las inmersiones
  y certificaciones repetidas que no caben entre los pendientes también quedan en `deferred`. Comparar
  los nombres de los sitios nuevos con los escritos a mano tiene 20 segundos; si no bastan, no entra
  nada y `limit` es `time`.
- **Bloqueo.** Importar y resolver un pendiente toman el mismo `pg_advisory_xact_lock` del usuario, no
  su fila. Antes de confirmar se relee que la conexión sigue sin revocar y el usuario, `APPROVED`.
- **Qué se puede deducir.** El permiso no lee el logbook, pero con los totales se puede averiguar,
  probando, si hay una inmersión a una hora, un sitio con un nombre o una certificación. Está aceptado:
  la pantalla dice que no puede ver ni borrar el logbook y no promete más.

## Servidor MCP

Lo que pueden hacer los agentes está en `docs/producto.md`, "Acceso de agentes (MCP)". Aquí, cómo
está hecho (`apps/web/src/lib/mcp/` y `apps/web/src/app/api/mcp/route.ts`).

- **SDK.** `@modelcontextprotocol/server` 2.6.0, versión exacta en `dependencies` de
  `apps/web/package.json`: entra en la imagen. Ya estaba en el lockfile como dependencia de
  desarrollo de `shadcn`; trae `@modelcontextprotocol/core` y usa el `zod` de la web.
- **Sin estado.** La pasarela de Paperclip habla la revisión `2025-11-25`, que el SDK sirve con
  `createMcpHandler(..., { legacy: "stateless" })`: un `McpServer` nuevo por petición, y `GET` y
  `DELETE` responden 405 en la ruta. La revisión `2026-07-28` va con `responseMode: "json"`, que el
  SDK avisa por consola una vez al cargar el módulo.
- **Orden de las comprobaciones** (`apps/web/src/lib/mcp/server.ts`), antes de que el SDK vea la
  petición: 503 sin emisor; 403 con un `Origin` presente que no sea el de `AUTH_URL`; 400 con el
  token en la query; el token bearer con `requireBearerAuth` del SDK y el verificador propio
  (`mcpTokenVerifier` en `apps/web/src/lib/oauth/verify.ts`), que da 401 con `resource_metadata`
  (y `error="invalid_token"` si había token); 429 con `Retry-After` pasadas 120 llamadas por minuto
  y conexión, donde cada mensaje de un lote JSON-RPC cuenta como una llamada (si el lote no cabe
  entero, no se ejecuta nada); un cuerpo de más de 1 MB, 413; y un `tools/call` de una herramienta del catálogo
  cuyo scope no tiene la conexión, 403 `insufficient_scope` con el scope que falta, sin ejecutar
  nada (en un lote, basta con una). `create_trip` y `update_trip` con una lista de viajes, 403
  `forbidden` sin desafío: no se arregla pidiendo más scopes.
- **El actor.** El verificador deja en `AuthInfo.token` la huella, nunca el valor, y el actor de
  agente en un `WeakMap` con `AuthInfo.extra` de clave, del que lo saca la fábrica del servidor:
  nada que llegue de fuera puede pasar por un actor.
- **Herramientas** (`apps/web/src/lib/mcp/tools/`, el catálogo en `index.ts`): cada una con nombre
  en `snake_case`, título, descripción en inglés, esquemas de entrada y de salida, anotaciones y
  su scope. El servidor de cada petición solo registra las que permiten los scopes de la
  conexión, las de crear y editar viajes solo con todos los viajes, y las de vídeos solo para un
  administrador con biblioteca. Los argumentos los valida la herramienta con
  `apps/web/src/lib/agent-schemas.ts`, no el SDK, para que un campo malo sea `invalid_input` con
  su nombre. La respuesta va en `structuredContent` y el mismo JSON en texto.
- **Lecturas** (`apps/web/src/lib/services/trip-reads.ts` y `dive-reads.ts`): con el usuario del
  actor en cada consulta, y la lista de viajes de la conexión en `list_trips`. Paginadas por `id`
  (`cursor` y `nextCursor`, 50 por defecto y 100 como máximo); `get_trip`, 500 elementos por
  sección como mucho, con `truncated`. Las fechas salen en el formato en que entran.
- **Logs.** `onerror` del SDK registra solo `error.name` y `error.message`; un error inesperado de
  una herramienta, su nombre y su clase (`[mcp] tool_error`). Nada de cabeceras, cuerpos ni
  tokens.

## Integraciones externas

Variables de entorno solo por nombre. Todas las de la web se leen en `apps/web/src`.

| Integración | Dónde | Variables | Si faltan |
|---|---|---|---|
| OAuth Google | `apps/web/src/lib/auth.config.ts` | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | El proveedor no se registra y su botón no aparece (`apps/web/src/app/auth/signin/page.tsx`) |
| OAuth GitHub | `apps/web/src/lib/auth.config.ts` | `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | Igual que Google |
| Enlace por email (Resend) | `apps/web/src/lib/auth.ts` | `RESEND_API_KEY`, `EMAIL_FROM` | Sin `RESEND_API_KEY` no hay login por email ni aviso al administrador de altas nuevas; `EMAIL_FROM` tiene un valor por defecto en el código |
| Aviso de alta al administrador | `apps/web/src/lib/auth.ts`, `notifyAdmin` | `ADMIN_EMAIL`, `AUTH_URL` | Sin `ADMIN_EMAIL` no se envía el aviso ni hay administrador automático; `AUTH_URL` forma el enlace del email y tiene valor por defecto |
| Servidor de autorización OAuth | `apps/web/src/lib/oauth/config.ts` | `AUTH_URL` | Sin una URL `https`, las rutas de OAuth responden 503 (ver "Servidor de autorización OAuth") |
| Documentos CIMD de clientes | `apps/web/src/lib/oauth/cimd.ts` | Ninguna | La URL la pone el cliente; si no se puede descargar o no es válida, la petición de autorización se rechaza sin redirigir |
| Login de desarrollo | `apps/web/src/lib/dev-login.ts`, `apps/web/src/lib/auth.ts` | `DEV_ADMIN_EMAIL`, `DEV_ADMIN_PASSWORD`, `DEV_TESTER_PASSWORD`, `ALLOW_DEV_LOGIN` | Sin las dos primeras no entra el administrador; sin `DEV_TESTER_PASSWORD` de 16 caracteres o más (más corta o vacía cuenta como no definida), no entra el usuario de pruebas `tester@dev.local`. Sin ninguno de los dos, el proveedor no existe. En producción, además, hace falta `ALLOW_DEV_LOGIN`. Revocación del usuario de pruebas: ver "Usuario de pruebas del login de desarrollo" |
| Biblioteca de vídeos y Jellyfin | `apps/web/src/lib/media-config.ts`, `apps/web/src/lib/jellyfin.ts` | `MEDIA_LIBRARY_PATH`, `JELLYFIN_URL`, `JELLYFIN_LIBRARY_PATH` | Sin las dos primeras no hay biblioteca: la pestaña de vídeos no aparece; `JELLYFIN_LIBRARY_PATH` es opcional |
| Mapas y teselas | Web: `apps/web/src/components/map/`, `apps/web/src/components/dives/DiveSitesMapView.tsx`; Android: `apps/android/app/trips/[id]/map.tsx`, `apps/android/src/components/DiveSitesMapModal.tsx` | Ninguna | Teselas de OpenFreeMap (orígenes en `connect-src` de `apps/web/src/proxy.ts`). En Android el mapa es una WebView que carga Leaflet, markercluster y MapLibre desde un CDN público |
| Google Play Billing (Android, Sub) | `apps/android/src/contexts/ProContext.tsx` (con `expo-iap`), `apps/android/src/lib/pro-products.ts` | Ninguna | Sin respuesta de Play, la app sigue con el último estado guardado (`@tripplanner/pro-entitlement`, ver `docs/datos.md`) y `/pro` muestra "Reintentar". No hay servidor ni claves de Google en el código. En la variante `full` no se llama |
| Geocodificación | `apps/web/src/lib/geocoding.ts`, `apps/android/src/lib/geocode.ts` | Ninguna | Nominatim de OpenStreetMap; si falla, devuelve `null` y el elemento queda sin coordenadas. La web limita el ritmo y cachea en memoria; Android resuelve antes los códigos IATA contra `apps/android/src/lib/data/iata-airports.json` |
| Tipos de cambio | `apps/web/src/lib/exchangeRate.ts` | Ninguna | API pública de tipos de cambio (constante `EXCHANGE_RATE_API`); si falla, devuelve `null` y el gasto se guarda sin conversión |
| Cifrado de tokens OAuth | `apps/web/src/lib/token-encryption.ts`, aplicado en `apps/web/src/lib/prisma.ts` | `TOKEN_ENCRYPTION_KEY` | Los tokens de `Account` se guardan en claro y se registra un error; al leer un token cifrado sin clave se devuelve `null` |
| Base de datos | `apps/web/src/lib/prisma.ts` | `DATABASE_URL` | Pendiente de confirmar el comportamiento exacto; el código usa el valor sin comprobarlo |

Android no tiene variables de entorno en tiempo de ejecución: `APP_VARIANT` y `SYNC_ENABLED` se
resuelven al compilar (`apps/android/app.config.ts`). Los campos sensibles de la base local
(documentos, referencias de reserva, notas) se cifran con claves guardadas en el Keystore vía
`expo-secure-store` (`apps/android/src/crypto/fieldEncryption.ts`).

### Usuario de pruebas del login de desarrollo

`tester@dev.local` (id `dev-tester-001`, "Usuario de pruebas") entra por el formulario de Dev Login
con `DEV_TESTER_PASSWORD`, solo donde el login de desarrollo está permitido. Es un usuario aprobado
y no administrador: lo de cualquier usuario sobre sus propios datos, nada de `/admin` ni de la
biblioteca de vídeos. Lo crean el seed (`apps/web/prisma/seed.ts`, en staging en cada arranque con
`SEED_ON_BOOT=true`) y `events.signIn`, que en cada pasada le vuelven a poner `isAdmin: false`, el
nombre y el correo fijos, pero nunca el estado. Empieza sin viajes ni inmersiones y el seed no borra
lo que cree.

- La sesión es un JWT en una cookie cifrada con `AUTH_SECRET`, sin fila en la base de datos. Caduca
  a los 30 días sin uso y cada uso la renueva (valores por defecto de `@auth/core`).
- Para cortarla: "Revocar" en `/admin` (pasa a `PENDING`) y después "Denegar" (pasa a `DENIED`). El
  layout y las actions leen el estado en cada petición y un grant OAuth solo vale con `APPROVED`,
  así que las dos cortan las sesiones abiertas y los grants; `DENIED` impide además un login nuevo. Ni el seed ni un login lo deshacen. Se
  vuelve a dar acceso con "Restaurar" en "Usuarios denegados".
- Cambiar `DEV_TESTER_PASSWORD` solo impide logins nuevos: no cierra las sesiones abiertas. Borrar
  la fila tampoco sirve, porque el siguiente seed la vuelve a crear con el mismo id y la cookie
  vuelve a valer.

## Qué datos salen del móvil (Android)

La app Android no tiene servidor propio ni SDK de analítica o de informes de fallos. Estos son
todos sus destinos de red. Cada uno recibe además, como cualquier petición, la IP del móvil.
Un destino nuevo se añade aquí en el mismo PR que lo introduce: de esta tabla salen el
formulario de seguridad de datos de Google Play y la política de privacidad. Se contrasta con
`grep -rnE "fetch\(|https?://" apps/android/app apps/android/src` (fuera de
`apps/android/src/db/seed.ts`, que solo existe en desarrollo).

| Destino | Qué recibe | Cuándo | Fichero |
|---|---|---|---|
| Nominatim de OpenStreetMap (`nominatim.openstreetmap.org`) | El texto del lugar que se geocodifica: nombre, dirección, región y país de un punto de inmersión; dirección o nombre y ciudad de un alojamiento; lugar o nombre y ciudad de una actividad; origen o destino de un vuelo que no es un código IATA conocido. Lleva el `User-Agent` fijo de la app | Al guardar uno de esos elementos si aún no tiene coordenadas | `apps/android/src/lib/geocode.ts`, llamado desde `apps/android/src/components/forms/` (`DiveSiteFormModal`, `AccommodationFormModal`, `ActivityFormModal`, `FlightFormModal`) |
| unpkg.com | La petición de Leaflet, markercluster y MapLibre, en versiones fijas | Al abrir un mapa (la WebView los carga) | `apps/android/app/trips/[id]/map.tsx`, `apps/android/src/components/DiveSitesMapModal.tsx` |
| OpenFreeMap (`tiles.openfreemap.org`) | El estilo `positron` y lo que pide para pintar la zona visible del mapa | Al abrir un mapa y al moverlo | Los mismos dos ficheros |
| Google Maps (`www.google.com/maps`) | Las coordenadas de un punto de inmersión | Solo si el usuario pulsa el enlace en la ficha del punto; lo abre el navegador o la app de Maps | `apps/android/app/dives/site-detail.tsx` |
| Web de Sub (`sub.acienfuegos.com`) | La página de la política de privacidad | Solo si el usuario pulsa "Política de privacidad" en ajustes; la abre el navegador | `apps/android/src/lib/links.ts`, `apps/android/app/settings.tsx` |
| Google Play (Google Play Billing, a través de la app de Play Store del móvil) | La consulta de las compras de Pro de la cuenta de Google del móvil, la de los productos y sus precios, la compra, su confirmación y la apertura de la página de la suscripción. Solo en Sub | Al arrancar Sub, al volver a ella, al abrir `/pro`, al comprar o restaurar y al pulsar "Gestionar suscripción" | `apps/android/src/contexts/ProContext.tsx` |

La copia de seguridad (`apps/android/src/backup/`) no es un destino de red: el fichero, cifrado con
la contraseña del usuario, sale del móvil solo si el usuario lo guarda en una carpeta o lo pasa a
otra app con la hoja de compartir de Android, y lo que haga esa app (Drive, el correo) ya no es de
Sub.

## Paquete compartido

`packages/shared/index.ts` reexporta cuatro módulos: `currencies.ts` (catálogo de monedas),
`country-names.ts` (códigos ISO 3166-1 y nombres en español e inglés), `import-schemas.ts`
(esquemas Zod de la importación) e `import-prompt.ts` (prompt del modo manual). Lo importan
las dos apps como `@tripplanner/shared`: un cambio aquí afecta a la web y a Android a la vez, y la
base de datos de Android depende de `country-names.ts` en su migración 7
(`apps/android/src/db/database.ts`).

## Tests

- Web: `apps/web/src/__tests__/`, con Vitest (`apps/web/package.json`, script `test`). Cómo se
  lanzan: `CLAUDE.md`, "Comandos de desarrollo".
- Los de OAuth y MCP (`oauth-*.test.ts`, `mcp-*.test.ts`, `agents-actions.test.ts`) corren en el
  entorno `node` de Vitest (`// @vitest-environment node`), con el `Request` y el `Response` de
  Node: los de happy-dom filtran cabeceras. Usan `apps/web/src/__tests__/helpers/fake-oauth-db.ts`,
  una base en memoria en la que dos peticiones a la vez se intercalan en cada `await`, como dos
  peticiones reales; las carreras contra PostgreSQL se comprueban en staging. Las llamadas MCP las
  hace `apps/web/src/__tests__/helpers/mcp-client.ts` contra la ruta, como la pasarela de
  Paperclip; las herramientas, una a una, van sobre `fake-service-db.ts`.
- Android: no tiene tests unitarios ni script `test`. La app compilada se prueba en un emulador (ver
  "Prueba de Android en el emulador").
- `packages/shared`: no tiene tests propios. Los esquemas compartidos se prueban desde
  `apps/web/src/__tests__/`.

### Pruebas e2e (web)

- Dónde: `apps/web/e2e/`, con Playwright (`apps/web/playwright.config.ts`, script `test:e2e`).
  Vitest las excluye (`apps/web/vitest.config.ts`). Corren contra `next start`, con un solo worker
  porque comparten la base de datos.
- Qué cubren: acceso (sin sesión, Dev Login y un usuario `PENDING`), viaje y actividad, sitio e
  inmersión vinculada a un viaje, cambio de idioma, desborde horizontal a 390 px, aprobación desde
  `/admin` y el usuario de pruebas (`06-usuario-pruebas`: contraseña errónea, entrada hasta
  `/dashboard`, sin acceso a `/admin` y revocación y denegación desde `/admin` con su sesión
  abierta; al final lo vuelve a aprobar) y la selección múltiple del equipaje con búsqueda y filtro
  (`07-equipaje-seleccion`) y la pantalla de consentimiento a 390 px en los dos idiomas
  (`08-consentimiento`), la importación del logbook desde la web y que la web responda mientras lee un
  fichero hostil (`09-importar-logbook`, también contra la imagen) y conectar un programa,
  sincronizar, las carreras contra PostgreSQL, lo pendiente en los dos idiomas y 500 inmersiones en
  menos de un minuto (`10-sincronizar-logbook`) y las sugerencias de agentes en la ficha del viaje,
  también a 390 px en los dos idiomas (`11-sugerencias`). `e2e/global-setup.ts` inserta los dos usuarios `PENDING` que usan; la sesión del
  `PENDING` la firma `e2e/support/auth.ts` con el `AUTH_SECRET` del servidor de la prueba.
- El consentimiento exige un `AUTH_URL` https, así que `playwright.config.ts` arranca además el mismo
  build en el puerto 3100 con `AUTH_URL=https://localhost:3100`; se visita por http. Lo usan
  `08-consentimiento` y `10-sincronizar-logbook`, que se saltan contra una imagen Docker.
- En local, la primera vez, `npx playwright install chromium` desde `apps/web/`. Antes de cada
  pasada, una base desechable recién migrada y sembrada (`npx prisma migrate deploy` y
  `npx prisma db seed`): el flujo de buceo cuenta con las inmersiones del seed y espera la nº 11.
  Después, `npm run build --workspace=apps/web` y `npm run test:e2e --workspace=apps/web`, con
  `DATABASE_URL` y las variables del paso "Pruebas e2e" de `.github/workflows/ci.yml`.
- `DEV_ADMIN_PASSWORD: e2e-solo-ci`, `DEV_TESTER_PASSWORD: e2e-tester-solo-ci` y
  `AUTH_SECRET: ci-placeholder` son públicos: están en el repo. `DEV_TESTER_PASSWORD` va también en
  el paso del smoke test del seed, para que cree al usuario de pruebas. Solo valen para la CI y en local; el `.env` de staging, el único con `ALLOW_DEV_LOGIN`,
  lleva otros.
- Contra una imagen Docker: con `E2E_EXTERNAL_SERVER=true`, Playwright no arranca `next start` y las
  pruebas van contra lo que ya responda en `http://localhost:3000`. Lo usa la acción
  `.github/actions/probar-imagen/` (ver "Despliegue"), que siembra con `SEED_ON_BOOT` y deja el
  artefacto `e2e-imagen`. Sus variables son las mismas de `ci.yml`: si cambian allí, cambian en
  `action.yml` y en `arrancar.sh`.
- Qué se corta: en el navegador, la fixture de `e2e/support/fixtures.ts` aborta todo lo que no
  vaya a `http://localhost:3000` o `http://localhost:3100` y la prueba falla si lo abortado no está en `ALLOWED_BLOCKED_HOSTS`
  (`e2e/support/network.ts`, las dos de teselas). Desde el servidor, en la CI, el paso "Cortar
  terceros en el servidor" resuelve a `127.0.0.1` y `::1` Nominatim, `open.er-api.com`, Resend y las
  teselas; en local ese corte no existe y el servidor sí sale a esos orígenes. Contra una imagen, el
  corte va dentro del contenedor (`--add-host` en `arrancar.sh`), porque el `/etc/hosts` del runner no
  le llega, y `terceros-cortados.cjs` lo comprueba desde dentro.
- Qué deja la CI: el artefacto `e2e` del run, 14 días, con el informe HTML (`playwright-report/`)
  y las capturas (`test-results/`) siempre, y trazas y vídeo solo de las pruebas que fallan. Lleva
  solo datos del seed y los ficticios de las pruebas (prefijo `E2E`, emails `@example.test`).

### Prueba de Android en el emulador

- Dónde: `scripts/android-ci/`. `.github/workflows/android-ci.yml` solo prepara la máquina y los
  llama. Corre en los PR a `develop` y `main` que cambian `apps/android/`, `packages/shared/`,
  `package.json`, `package-lock.json`, esos scripts o el workflow. No es un check obligatorio: con el
  filtro de rutas, los demás PR se quedarían esperándolo.
- `compilar.sh <base|cabeza> <variante> <salida>`: `npm ci`, `expo prebuild` con la plantilla del
  `expo` instalado y `assembleRelease` solo para `x86_64`. La cabeza es la mezcla del PR con su rama
  de destino, como en `ci.yml`; la base, esa rama sin el PR. Las APK van firmadas con la clave de
  depuración pública de la plantilla, así que una se instala sobre la otra. No se publican. Falla si
  la cabeza lleva R8 activado.
- `emulador.sh <variante> <APK> <resultados>`: pasa los tests de los propios scripts
  (`*.test.mjs`), crea un emulador con la imagen AOSP de Android 16, sin Google Play, y lanza
  `prueba.mjs`.
- `prueba.mjs`: maneja la app con `adb` y `uiautomator`. Con la APK de la base crea un viaje y un
  vuelo con referencia cifrada y fecha del selector; instala encima la de la cabeza y comprueba que
  siguen. Después abre las pestañas del viaje, la hoja "Más", el formulario de inmersión, el de punto de
  inmersión, el de importar con IA, el mapa, los ajustes y los enlaces `tripplanner://` o `sub://`. En
  `dive-public`, también las pestañas de buceo y `/pro` sin Google Play; en `full`, la copia de
  seguridad: guardar, importar tras borrar los datos, compartir e importar una copia hecha con la base.
- `equipaje.mjs`: los pasos "Equipaje" de `prueba.mjs`, al final y en las dos variantes. Crear, editar
  y borrar maletas y objetos, las dos vistas, la lista predeterminada, importar con IA, la selección
  múltiple, la búsqueda y el filtro, desmarcar, copiar de otro viaje, compartir, el peso en kg y en lb
  y que al borrar el viaje no queden maletas. Cada paso escribe sus viajes ("Equipaje …") en la base
  con la app parada, los maneja desde la pantalla y compara la lista entera y la base con lo esperado.
  Los viajes no se crean desde la app porque Sub, sin Pro, solo deja uno. No cubre los textos en
  inglés ni que lo que había antes de la versión 9 de la base siga en "Sin maleta".
- `viajes.mjs`: los pasos "Viajes", los últimos, porque borran todos los viajes que haya. En las dos
  variantes, los márgenes de la tarjeta de la lista y crear un viaje desde el enlace `…://trips/new`.
  En Sub, además, que "Bloqueado" se lea entero, que se quite al borrar el viaje más reciente, que la
  franja "Solo lectura" no quede bajo la barra de estado ni deje un hueco en la cabecera, y que el
  enlace no cree un segundo viaje.
- Qué la pone en rojo: un texto esperado que no aparece, el proceso de la app que se cierra, un
  `FATAL EXCEPTION`, un fallo nativo o un ANR de la app, y cualquier error de `ReactNativeJS` en
  `logcat`. Si falla un paso que abre la app desde cero, los demás se prueban igual y el job acaba en
  rojo.
- Busca los textos en español tal como se ven: si cambia uno de los que usa, se cambia también en
  `prueba.mjs`. En los pasos que recorren las dos APK (los de "Base" y las funciones que comparten con
  la cabeza: `irAViajes`, `crearDatos`, `comprobarDatos`, `fotografiar` y `guardarCopia`), el patrón tiene que admitir el texto viejo
  y el nuevo: si solo admite el nuevo, la base sale en rojo.
- Barra de navegación: con botones y con gestos, la prueba exige que el "+" de "Viajes", las filas de
  la hoja "Más" y el botón de guardar un vuelo queden enteros por encima de ella. Un `Modal` a pantalla
  completa envuelve su contenido en `ModalScreen` (`apps/android/src/components/`), que deja libres
  las barras del sistema.
- Red: el mapa baja Leaflet de unpkg y las teselas de OpenFreeMap. Si unpkg no responde al runner, el
  contenido del mapa queda en aviso. El vuelo va entre códigos IATA y no llama a Nominatim.
- Qué deja: los artefactos `android-full` y `android-dive-public`, 14 días, con las capturas,
  `logcat.txt` y, si falla, el volcado de la pantalla. En `comparar/`, las de inicio, viaje, mapa,
  buceo y ajustes por parejas, `-base` y `-cabeza`, en claro y en oscuro. Solo datos inventados.

## Despliegue

**Imagen de un hotfix.** `hotfix.yml` corre en los PR a `main` desde una rama `hotfix/*` del mismo
repo, con tres trabajos:

- *Construir* (`contents: read`): el gate de `npm audit`, el build y la imagen como artefacto, con su
  sha256. No usa la caché de capas: la de un PR la escriben también sus commits anteriores, y una
  capa sin revisar acabaría en la imagen que se promueve.
- *Probar* (`contents: read`): comprueba el sha256, carga la imagen y le pasa
  `.github/actions/probar-imagen/`: Trivy, las migraciones sin salida a internet, el contenedor con su
  entrypoint real contra el Postgres del trabajo, `scripts/hotfix-comprobar.sh` y las e2e. Tampoco usa cachés: su resultado decide si la
  imagen se publica.
- *Publicar*: comprueba el sha256, sube `ghcr.io/aacienfuegos/tripplanner:hotfix-<árbol>` y atesta su
  digest. No lleva `checkout` ni ejecuta nada del repo o de la imagen. `<árbol>` es
  `git rev-parse HEAD^{tree}` de lo construido, que en un PR es la mezcla de prueba.

A mano (Actions, "Hotfix", "Run workflow"): sin `digest`, el circuito entero sobre la rama elegida;
con uno, solo *Probar* sobre esa imagen ya publicada.

**Imagen de producción.** En el push a `main`, `deploy-production.yml` busca `:hotfix-<árbol de main>`
(trabajo `buscar`). La promueve a `latest`, por digest y sin reconstruir, solo si la firmó `hotfix.yml`,
si el commit de su certificado tiene el mismo árbol que `main` y si vuelve a pasar Trivy. Si algo de
eso falla, la construye como en cualquier release, el resumen del run dice el motivo y `probar` le pasa
la misma acción por su digest.

**Atestación de la imagen de producción.** En `deploy-production.yml`, el trabajo `atestar` firma con
`actions/attest` el digest que ha quedado en `latest`, el promovido o el que ha dado el `docker push`, y
sube la atestación a GitHub y a `ghcr.io`. Si la imagen se ha construido ahí, espera a que pase `probar`.
Es el único trabajo de ese workflow con `id-token: write` y no lleva `checkout` ni ejecuta nada del repo
o de la imagen. Para comprobar un digest antes de desplegarlo:

```bash
gh attestation verify oci://ghcr.io/aacienfuegos/tripplanner@sha256:<digest> \
  --repo aacienfuegos/tripplanner \
  --signer-workflow aacienfuegos/tripplanner/.github/workflows/deploy-production.yml \
  --source-ref refs/heads/main
```

**Atestación de la imagen de staging.** En el push a `develop`, el trabajo `atestar` de
`deploy-staging.yml` firma igual, y con las mismas condiciones, el digest que ha dado el `docker push` de
`:staging`. Si otro push cancela el run entre el `docker push` y la firma, `:staging` queda sin firmar
hasta el build siguiente. Para comprobar un digest de staging:

```bash
gh attestation verify oci://ghcr.io/aacienfuegos/tripplanner@sha256:<digest> \
  --repo aacienfuegos/tripplanner \
  --signer-workflow aacienfuegos/tripplanner/.github/workflows/deploy-staging.yml \
  --source-ref refs/heads/develop
```

Para producción, exige siempre `deploy-production.yml` y `refs/heads/main`: sin ellos se aceptaría una
imagen de staging, que está firmada por el mismo repositorio.

Entornos y ramas: `CLAUDE.md`, secciones "Entornos web", "Estrategia de ramas" y "Hotfix".

### APK de Android

Cada push a `develop` o `main` compila TripPlanner y Sub y deja sus APK, firmadas, en una
pre-release de GitHub por rama (`.github/workflows/android-apk.yml`). También se lanza a mano desde
Actions ("Run workflow", eligiendo `develop` o `main` en "Use workflow from"); el botón solo sale
cuando el workflow ya está en `main`, que es la rama por defecto del repo.

Enlaces fijos (públicos, sin sesión en GitHub):

| Rama | Pre-release | APK directas |
|---|---|---|
| `develop` | `https://github.com/aacienfuegos/tripplanner/releases/tag/apk-develop` | `https://github.com/aacienfuegos/tripplanner/releases/download/apk-develop/TripPlanner-dev.apk`, `…/apk-develop/Sub-dev.apk` |
| `main` | `https://github.com/aacienfuegos/tripplanner/releases/tag/apk-main` | `https://github.com/aacienfuegos/tripplanner/releases/download/apk-main/TripPlanner.apk`, `…/apk-main/Sub.apk` |

Cada build borra la pre-release de su rama y la vuelve a crear, con la etiqueta fija (`apk-develop`
o `apk-main`) sobre el commit del build, el título `<rama> 1.0.<n> (<sha7>)` y, en las notas, el
commit, la fecha UTC, el enlace al run y la huella SHA-256 del certificado. Entre el borrado y la
creación hay unos segundos sin release. No se marca como "latest".

**Paquetes por canal.** `app.config.ts` los decide con `APP_CHANNEL` (ver "Variantes de build" en
`CLAUDE.md`):

| Canal | TripPlanner | Sub | Nombre |
|---|---|---|---|
| `develop` (APK de GitHub) | `com.aacienfuegos.tripplanner.develop` | `com.aacienfuegos.sub.develop` | `TripPlanner dev`, `Sub dev` |
| `main` (APK de GitHub) | `com.aacienfuegos.tripplanner.main` | `com.aacienfuegos.sub.main` | `TripPlanner`, `Sub` |
| sin `APP_CHANNEL` (build local y EAS para Play) | `com.aacienfuegos.tripplanner` | `com.aacienfuegos.sub` | `TripPlanner`, `Sub` |

Los paquetes sin sufijo son solo para Play. Play firma por defecto con una clave que genera Google
(Play App Signing), y con el mismo paquete y otra firma Android no instala una encima de la otra:
la única salida sería desinstalar, que borra los datos locales. Por eso ninguna APK de GitHub lleva
el paquete de Play, y las de `develop` y `main` conviven en el mismo móvil. Coste: en la Sub de
`main` de GitHub, y en Sub dev, la compra de Pro no funciona (el cobro de Play solo va con el
paquete dado de alta en Play Console) y se comportan como la versión gratuita; Pro de Sub se prueba
en un build local con `__DEV__` y la compra de verdad, en Play.

**Versión.** `versionCode` = `github.run_number` del workflow y `versionName` = `1.0.<n>`; la línea
"Versión" de Ajustes añade el commit (`APP_COMMIT`). `github.run_number` es por fichero de
workflow: si se renombra `android-apk.yml`, vuelve a 1 y las APK nuevas no se instalan encima de
las que ya hay (habría que desinstalar).

**Herramientas de prueba.** Las APK de `develop` llevan la sección de desarrollo de Ajustes (botón
de cargar los datos de prueba y, solo en TripPlanner dev, el interruptor de Pro); las de `main`, no
(`apps/android/src/lib/dev-tools.ts`, ver "Ajustes" en `docs/pantallas.md`).

#### Obtainium

Una entrada por APK, para que avise y actualice sola:

1. "Añadir app" con la URL `https://github.com/aacienfuegos/tripplanner`.
2. Activar "Include prereleases" y "Use release title as version": la etiqueta es fija, así que
   sin el título como versión Obtainium no ve los builds nuevos.
3. Filtro de títulos de release: `^develop ` (o `^main `).
4. Filtro de APK: `^TripPlanner-dev\.apk$` (o `^Sub-dev\.apk$`, `^TripPlanner\.apk$`, `^Sub\.apk$`).

Si comprueba justo en los segundos en que no hay release, lo vuelve a intentar en la siguiente
comprobación.

#### La clave de firma

Una sola clave para las cuatro apps (decisión de los requisitos de CIE-1504), PKCS12 con la misma
contraseña para el almacén y la clave. Vive en dos secretos del `environment` `android-firma`,
`ANDROID_KEYSTORE_BASE64` y `ANDROID_KEYSTORE_PASSWORD`, y en el gestor de contraseñas de Andrés
junto con la contraseña y la huella. No está en el repo: `*.jks` está en el `.gitignore` de la raíz
y en el de `apps/android`.

**Paso 0, una vez, antes del primer build** (Andrés, desde su ordenador, con su sesión de `gh` y un
JDK para `keytool`). Todo en un directorio temporal fuera del repo, que se borra al final: así un
`git add -A` en el checkout no puede subir el `.jks` a un repo público.

1. Genera la clave:

   ```bash
   DIR=$(mktemp -d)
   keytool -genkeypair -v -storetype PKCS12 -keystore "$DIR/tripplanner-apk.jks" \
     -alias tripplanner -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=TripPlanner"
   ```

   Pide la contraseña.
2. Saca la huella, que es pública:

   ```bash
   keytool -list -v -keystore "$DIR/tripplanner-apk.jks" -alias tripplanner | grep 'SHA256:'
   ```

   Se guarda con la clave (punto 5) y es la que se compara en la primera instalación de cada app.
3. Crea el `environment` con su política de ramas, que solo admite `develop` y `main`:

   ```bash
   gh api -X PUT repos/aacienfuegos/tripplanner/environments/android-firma \
     -F 'deployment_branch_policy[protected_branches]=false' \
     -F 'deployment_branch_policy[custom_branch_policies]=true'
   gh api -X POST repos/aacienfuegos/tripplanner/environments/android-firma/deployment-branch-policies \
     -f name=develop -f type=branch
   gh api -X POST repos/aacienfuegos/tripplanner/environments/android-firma/deployment-branch-policies \
     -f name=main -f type=branch
   ```

   El `-f type=branch` hace falta: sin él, un dispatch desde una etiqueta llamada `develop` pasaría
   la política. Si el `environment` ya existe (GitHub lo crea vacío la primera vez que un run lo
   referencia), el `PUT` lo configura igual.
4. Sube los dos secretos al `environment`:

   ```bash
   base64 -w0 "$DIR/tripplanner-apk.jks" | gh secret set ANDROID_KEYSTORE_BASE64 --env android-firma
   gh secret set ANDROID_KEYSTORE_PASSWORD --env android-firma
   ```

   El segundo pide la contraseña por teclado. `base64 -w0` es el de GNU; en macOS, `base64 -i
   "$DIR/tripplanner-apk.jks"`, que ya sale en una línea.
5. Guarda el `.jks`, la contraseña y la huella en el gestor de contraseñas y borra el directorio:
   `rm -rf "$DIR"`.

Sin el paso 0, `build` termina en verde y `publicar` falla en "Comprobar los secretos", con un
mensaje que remite aquí; no se publica nada.

**Comparar la huella en la primera instalación.** Una vez instalada una app, Android rechaza una
actualización firmada con otra clave; la primera vez, no. Antes de instalar cada app por primera
vez, con la APK descargada en el ordenador y el `build-tools` del SDK de Android:

```bash
apksigner verify --print-certs TripPlanner-dev.apk | grep 'SHA-256 digest'
```

Tiene que dar la huella guardada en el gestor. `keytool` la escribe en mayúsculas y separada por
`:`, y `apksigner` en minúsculas y sin separar; para compararlas, `tr -d ':' | tr 'A-F' 'a-f'` sobre
la de `keytool`. La referencia es la del gestor, no la de las notas de la release ni la de este
documento: quien pueda cambiar la release (cualquiera con `contents: write`, también la App de los
agentes) puede cambiar las notas, y `docs/` no tiene dueño en `CODEOWNERS`.

La huella de la clave actual, para consulta, es:

```
900fcd16dfb65801537405e235fedef5869ba1421c1b4198bfe8a67273ce1da1
```

**Si la clave se pierde o se filtra**: se genera otra con el paso 0 (sustituyendo los dos secretos),
se cambia la huella de este documento y cada app instalada hay que desinstalarla antes de instalar
la nueva, lo que borra sus datos locales (antes, "Exportar copia" en Ajustes). No hay rotación
automática.

#### Seguridad de la firma

- **Qué se protege.** Quien tenga la clave puede publicar una APK que Android instala encima de las
  de Andrés como actualización legítima, con acceso a sus datos locales y a las claves de cifrado
  de campos del Keystore de la app (`apps/android/src/crypto/fieldEncryption.ts`).
- **Quién la usa.** Solo el job `publicar`, en el `environment` `android-firma`, que solo admite
  `develop` y `main`: el workflow no corre en PR, y un fork o un dispatch desde otra rama no llegan a
  los secretos. `publicar` no hace `checkout` ni ejecuta código de dependencias (ni `npm`, ni
  Gradle, ni `expo`): descarga los artefactos, usa `aapt2` y `apksigner` del SDK del runner y `gh`.
  Los secretos solo están en el `env:` de los tres pasos que los usan; la contraseña llega a
  `apksigner` por `env:`, y el keystore, a un fichero `077` en `$RUNNER_TEMP` que se borra con
  `if: always()`. El job `build` no tiene secretos y su token es de solo lectura.
- **Qué firma.** Antes de decodificar la clave, `publicar` comprueba que el artefacto trae
  exactamente los dos ficheros de su rama, con el `package` de una tabla escrita en el workflow y
  sin `sharedUserId`. Hace falta porque las cuatro apps comparten firma y `develop` admite merges
  sin Andrés: sin la comprobación, un build de `develop` podría firmar una APK con el paquete de
  `main` y, como su `github.run_number` es mayor, instalarse encima. La tabla está en `/.github/`,
  con dueño en `CODEOWNERS`, así que cambiarla exige a Andrés. Ninguna fila lleva un paquete sin
  sufijo: esta clave nunca firma una APK con el paquete de Play, y aunque se filtrara no serviría
  para actualizar las apps instaladas desde Play.
- **Firma compartida.** Ninguna de las cuatro apps puede definir permisos `signature` ni
  proveedores protegidos por firma sin revisar este punto: las otras tres, firmadas con la misma
  clave, los tendrían.
- **Riesgos que quedan (cadena de suministro).** Una dependencia comprometida en `build` puede
  alterar el APK que luego se firma, aunque no llevarse la clave. Para npm es el mismo riesgo que
  la imagen web, con el mismo gate delante (`scripts/npm-audit.mjs`). El gate no cubre el resto:
  la distribución de Gradle que descarga el wrapper de la plantilla, y las dependencias de Maven
  Central y de Google que resuelve Gradle sin verificar firmas ni sumas. La plantilla de
  `expo prebuild` es `expo/template.tgz` del paquete `expo` del lockfile, que se pasa con
  `--template` para que `expo` no la baje del registry. El log de `build` deja la versión de la
  plantilla y la de Gradle.
- **Pro en las APK de develop.** La release `apk-develop` es pública y Pro de Sub es de pago, así que
  Sub dev no lleva el interruptor de Pro (`DEV_PRO_TOGGLE` exige la variante `full` y lo aplica
  `ProContext.tsx`, no solo la pantalla). En TripPlanner dev el interruptor solo apaga un Pro que
  ya es gratuito.
- **Vuelta atrás.** Revertir el workflow; las releases se borran a mano (`gh release delete
  apk-develop --cleanup-tag`) y el `environment` con sus secretos, desde Settings del repo. Las
  apps instaladas siguen funcionando: no hay datos en servidor.
