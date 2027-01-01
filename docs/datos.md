# Datos

Qué se guarda, de quién es y quién puede tocarlo. Los campos y enums no se copian: la fuente es
`apps/web/prisma/schema.prisma` para la web y `apps/android/src/db/database.ts` para Android.

## Web (PostgreSQL con Prisma)

### Modelos

Fuente: `apps/web/prisma/schema.prisma`. Los identificadores son cadenas `cuid()` salvo
`Settings` (fila única `global`) y las tablas de enlace de vídeos (clave compuesta).

| Grupo | Modelos | Relación con el usuario |
|---|---|---|
| Auth | `User`, `Account`, `Session`, `VerificationToken`, `Settings` | `Account` y `Session` cuelgan de `User`. `VerificationToken` (enlaces por email) no tiene relación. `Settings` es global, no de un usuario |
| Viajes | `Trip`; hijos `Destination`, `Flight`, `Accommodation`, `Activity`, `Document`, `Expense`, `Task`, `PackingItem`, `Suitcase` | `Trip` pertenece a un `User`; los hijos, a un `Trip` |
| Buceo | `DiveArea`, `DiveSite`, `DiveLog`, `DiveProfileSample`, `DiveEquipment`, `DiveEquipmentService`, `DiveCertification` | Todos llevan `userId` salvo `DiveProfileSample`, que cuelga de `DiveLog` |
| Vídeos | `MediaClip`, `MediaClipLink`, `MediaSiteOffset` | `MediaClip` y `MediaSiteOffset` llevan `userId`; `MediaClipLink` une un clip con una inmersión |
| Agentes (OAuth) | `OAuthClient`, `AgentGrant`, `AgentGrantTrip`, `OAuthAuthorizationRequest`, `OAuthCode`, `OAuthToken` | `AgentGrant` (conexión) y `OAuthAuthorizationRequest` llevan `userId`; un `OAuthClient` manual lleva `ownerUserId` y uno CIMD no tiene dueño; `AgentGrantTrip`, `OAuthCode` y `OAuthToken` cuelgan de la conexión |
| Dispositivos (OAuth) | `OAuthDeviceCode` | Lleva `userId` desde que alguien escribe su código; cuelga de un `OAuthClient` y, autorizado, de su conexión |
| Diving Log | `DiveImportItem` | Lleva `userId` |
| Agentes (registro) | `AgentAuditEntry` | Lleva `userId`; la conexión (`grantId`) y el viaje (`tripId`) van sin relación |
| Agentes (sugerencias) | `AgentSuggestion` | Cuelga de un `Trip`; la conexión (`grantId`) va sin relación |

Relaciones entre modelos, a alto nivel:

- `PackingItem` puede estar en una `Suitcase` (maleta) del mismo viaje. La base de datos no
  comprueba que la maleta sea del mismo viaje que el objeto; lo comprueban las acciones de
  `apps/web/src/actions/packing.ts`, `suitcases.ts` e `import.ts`, que filtran todo identificador
  que llega del cliente por el viaje. El peso de la maleta se guarda en gramos enteros
  (`weightGrams`, de 0 a 1000 kg) y se muestra en la unidad del perfil del usuario.
- `DiveSite` puede pertenecer a una `DiveArea`; `DiveLog` puede estar en un `DiveSite` y vinculado
  a un `Trip`.
- `DiveLog` y `DiveEquipment` tienen una relación muchos a muchos implícita de Prisma (campo
  `equipment` en `DiveLog`, `diveLogs` en `DiveEquipment`).
- `DiveEquipmentService` es el historial de mantenimiento de un `DiveEquipment`.
- `MediaClipLink` solo guarda las correcciones manuales; los emparejamientos automáticos de clip e
  inmersión se calculan al leer (comentario del modelo en el esquema).
- `Trip`, `DiveSite`, `DiveLog` y `DiveCertification` tienen `externalId` único por usuario, para
  reimportar sin duplicar (`@@unique([userId, externalId])`).
- Una `AgentGrant` es la conexión de un agente: un cliente (`OAuthClient`), un nombre, los viajes
  (todos, `allTrips`, o la lista de `AgentGrantTrip`), los scopes concedidos, el último uso y, si
  está revocada, cuándo y por qué (`USER`, `CLIENT_DELETED`, `TOKEN_REUSE`, `INACTIVE`).
- `OAuthAuthorizationRequest` guarda una petición de autorización validada durante 10 minutos,
  hasta que el usuario decide en la pantalla de consentimiento. `OAuthCode` y `OAuthToken`
  (acceso y refresco) tienen como clave la huella SHA-256 del valor: el valor no se guarda, ni
  el del token CSRF de la petición (`csrfTokenHash`).
- `OAuthDeviceCode` es la petición de un programa sin navegador: las huellas del código largo
  (`tpdc_`, que solo tiene el programa) y del corto (que escribe el usuario), 10 minutos de vida y qué
  se decidió. Caducados, se borran al crear otro.
- `DiveImportItem` es una fila de Diving Log que no ha entrado: `PENDING` espera al usuario y guarda en
  `payload` lo necesario para crearla, en `targetId` lo metido a mano a lo que se parece y en
  `diveExternalIds` las inmersiones que esperan a ese sitio o viaje; `DISCARDED` no vuelve a entrar al
  sincronizar. Único por `(userId, kind, externalId)`. Resuelto, se borra, salvo un viaje rechazado.
  `samples` son las muestras de su perfil, para sumarlas al tope sin leer el `payload`.
- `AgentAuditEntry` es el registro de lo que escribe un agente: la conexión, la acción
  (`CREATED`, `UPDATED`, `DELETED`, `SUGGESTED`), el tipo y el ID del elemento, el viaje si lo
  hay y, en una edición, `changes` con `{campo: [antes, después]}` de los campos que cambian. En
  un borrado, `snapshot` guarda la fila entera, con su ID, para restaurarla, y `restoredAt`,
  cuándo se restauró. Las entradas `DELETED` de las últimas 24 horas de cada conexión son también
  su límite de 20 borrados. El viaje va sin relación para que la entrada sobreviva al viaje; cada
  escritura de un agente borra las entradas del usuario de más de 90 días
  (`apps/web/src/lib/services/audit.ts`).
- `AgentSuggestion` es un alojamiento o una actividad (`kind`) que propone un agente sin
  añadirlo: `payload` lleva los datos con el mismo esquema que crearlo, y `status` es `PENDING`,
  `ACCEPTED` (con `resultId`, el elemento creado, que toma el ID de la sugerencia) o
  `DISMISSED`, con `resolvedAt`. No es un elemento del viaje: el mapa, los gastos y los
  contadores no la leen, y la cronología de la ficha la enseña aparte, como sugerencia. Cada conexión tiene como mucho 50 `PENDING` en un viaje, contadas
  con su fila de `AgentGrant` bloqueada, y cada sugerencia nueva borra las del usuario resueltas
  hace más de 90 días (`apps/web/src/lib/services/suggestions.ts`).
- Los 15 modelos que puede escribir un agente (`Trip`, sus ocho secciones, `DiveArea`,
  `DiveSite`, `DiveLog`, `DiveEquipment`, `DiveEquipmentService` y `DiveCertification`) llevan
  `agentGrantId`, la marca de la conexión que los escribió la última vez. Va sin relación: una
  conexión no se borra salvo con su usuario, que se lleva todo. Cualquier escritura de la web en
  el elemento la pone a `null`.

### Borrados

Leídos de los `onDelete` del esquema:

- **En cascada.** Borrar un `User` borra sus `Account`, `Session`, `Trip`, `DiveArea`,
  `DiveSite`, `DiveLog`, `DiveEquipment`, `DiveEquipmentService`, `DiveCertification`,
  `MediaClip` y `MediaSiteOffset`. Borrar un `Trip` borra sus nueve modelos hijos. Borrar un
  `DiveLog` borra sus `DiveProfileSample` y `MediaClipLink`; borrar un `DiveEquipment`, su
  historial; borrar un `MediaClip`, sus `MediaClipLink`. Borrar un `User` borra también sus
  clientes manuales, conexiones, peticiones de autorización y entradas del registro de agentes;
  una conexión se lleva sus viajes, códigos y tokens, y un viaje borrado sale de las conexiones
  que lo tenían y se lleva sus sugerencias.
- **Lo importado de Diving Log.** Borrar un `DiveLog`, `DiveSite`, `DiveCertification` o `Trip` con
  `externalId`, desde la web o con un agente, deja un `DiveImportItem` `DISCARDED` en la misma
  transacción (`apps/web/src/lib/services/dive-import-discards.ts`). Lo mira la sincronización, no la
  importación web ni Restaurar.
- **Por un agente.** Un agente borra un elemento por llamada y deja su fila en el registro, desde
  donde el usuario la restaura durante 90 días (`apps/web/src/lib/services/restore.ts`). No borra
  un sitio con inmersiones, una zona con sitios ni un equipo con inmersiones o mantenimiento, ni
  ningún viaje ni inmersión; desde la web se siguen borrando como dice el punto siguiente.
- **Borrado lógico.** Un `OAuthClient` no se borra: se marca `deletedAt` y sus conexiones se
  revocan. Las conexiones tampoco se borran: se revocan (`revokedAt`).
- **A nulo.** Borrar un `Trip` deja sus inmersiones sin viaje; borrar un `DiveSite`, sus
  inmersiones sin sitio; borrar una `DiveArea`, sus sitios sin área; borrar una `Suitcase`, sus
  objetos sin maleta. Al borrar una maleta desde la app, la acción elige qué pasa con sus objetos:
  quedan sin maleta y desmarcados, o se borran con ella (`deleteSuitcase` en
  `apps/web/src/actions/suitcases.ts`).

### Migraciones

En `apps/web/prisma/migrations/`. Se aplican al arrancar el contenedor con `prisma migrate
deploy` (`docker/entrypoint.sh`, descrito en `CLAUDE.md`). Para crearlas en local y regenerar el
cliente, ver `CLAUDE.md`.

## Android (SQLite local)

- Fichero `tripplanner.db` abierto con `expo-sqlite` en `apps/android/src/db/database.ts`, con
  `journal_mode = WAL` y `foreign_keys = ON`.
- Versión actual del esquema: **9** (`PRAGMA user_version` y `CURRENT_SCHEMA_VERSION`, última
  migración del mismo fichero). Las migraciones se encadenan por versión y una publicada no se
  edita (`CLAUDE.md`, "Base de datos SQLite"). Las aplica `migrate(database)` a la base de la app al
  arrancar y **también a la base de una copia de seguridad** antes de importarla, que puede venir
  de cualquier versión anterior: una migración nueva tiene que funcionar sobre las dos (ver "Copia
  de seguridad").
- Columnas en snake_case y tipos TypeScript con los mismos nombres (`CLAUDE.md`). Identificadores
  enteros autoincrementales.
- Sin cuenta ni servidor: todo vive en el dispositivo. Algunos campos sensibles (documentos,
  referencias de reserva, notas) van cifrados con una clave guardada en el Keystore
  (`apps/android/src/crypto/fieldEncryption.ts`, usado por `flights.ts`, `accommodations.ts`,
  `activities.ts`, `documents.ts` e `import.ts` de `apps/android/src/db/`). Las columnas cifradas
  están listadas en `ENCRYPTED_COLUMNS` (`apps/android/src/crypto/encryptedColumns.ts`): hoy
  `booking_ref`, `confirmation_url` y `notes` de `flights`, `accommodations` y `activities`, y
  `name` y `notes` de `documents`. **Una columna cifrada nueva se añade a esa lista**: la copia de
  seguridad la usa para descifrar al exportar y volver a cifrar al importar, y la que falte viaja
  cifrada con la clave del otro móvil, que no se puede leer.
- Preferencias (tema, idioma y sistema de unidades) en AsyncStorage, no en SQLite
  (`apps/android/src/contexts/ThemeContext.tsx`, `apps/android/src/contexts/I18nContext.tsx`,
  `apps/android/src/contexts/UnitsContext.tsx`). El sistema de unidades es métrico si no hay nada
  guardado (clave `@tripplanner/unit-system`).
- El estado del Pro de Sub va en AsyncStorage, clave `@tripplanner/pro-entitlement`, con la forma
  `{ isPro: boolean, pending: boolean, kind: "subscription" | "lifetime" | null, checkedAt: string }`
  (`checkedAt` en ISO 8601). Lo escribe `apps/android/src/contexts/ProContext.tsx` cada vez que
  Google Play contesta a la consulta de compras, y lo lee al arrancar para seguir con Pro sin
  conexión; si no pasa el esquema (`storedEntitlementSchema`, `apps/android/src/lib/pro-entitlement.ts`),
  se ignora. En la variante `full` no se lee ni se escribe.
- `packing_items` puede estar en una maleta (`suitcase_id`, versión 9) del mismo viaje. Como en la
  web, la base de datos no comprueba que la maleta sea del mismo viaje: lo comprueba
  `requireSuitcaseInTrip` antes de cada escritura que recibe una maleta, y toda escritura en bloque
  filtra por `trip_id` (`apps/android/src/db/packing.ts`, `apps/android/src/db/suitcases.ts`). El
  peso se guarda en gramos enteros (`weight_grams`), como en la web.

### Copia de seguridad (Android)

Fichero `.tpcopia` que el usuario exporta desde ajustes y se lleva a otro móvil
(`apps/android/src/backup/`). Lleva la base entera y las tres preferencias, cifradas con una
contraseña que no se guarda en ningún sitio.

- **Cabecera** en claro, 56 bytes (`format.ts`): `TPCOPIA` en ASCII, versión de formato (1), id de
  KDF (1 = scrypt), `log2 N`, `r` y `p`, sal de 16 bytes, comprobación de la contraseña de 16 bytes
  y nonce de 12 bytes. Al leerla solo se acepta scrypt con `log2 N` de 15 a 18, `r` = 8 y `p` de 1
  a 4; fuera de eso, "no es una copia" antes de derivar nada. Hoy se escribe con N = 2^16, r = 8 y
  p = 2; como van en la cabecera, se pueden subir sin romper las copias viejas.
- **Clave**: scrypt (`@noble/hashes`) de la contraseña con la sal, 64 bytes. Los 32 primeros son la
  clave AES; con los 32 siguientes se calcula la comprobación, `HMAC-SHA256(clave2,
  "tpcopia-check")` truncado a 16 bytes, que distingue una contraseña incorrecta de un fichero
  dañado.
- **Contenido**, detrás de la cabecera: AES-256-GCM (`expo-crypto`) con la cabecera entera como
  datos adicionales autenticados y la etiqueta de 16 bytes al final. Descifrado es un JSON
  validado con Zod (`backupContentSchema`): `{ app: "tripplanner", format: 1, schemaVersion,
  appVariant, createdAt, prefs: { theme, language, unitSystem }, db }`, con `db` la base SQLite
  serializada en base64.
- **La base va con los campos cifrados en claro** (los de `ENCRYPTED_COLUMNS`), para que el móvil
  que la importa los cifre con su propia clave del Keystore, y pasada por `VACUUM` para que no
  lleve en las páginas libres filas ya borradas.
- **Tope**: `MAX_BACKUP_BYTES`, 64 MiB, comprobado con el tamaño del fichero antes de leerlo.
- **Importación** (`import.ts`), sin tocar la base de la app hasta el último paso: cabecera,
  contraseña, GCM, Zod, `schemaVersion` no mayor que `CURRENT_SCHEMA_VERSION`, base en memoria con
  `integrity_check` y `user_version` igual a `schemaVersion`, `migrate`, el esquema
  (`sqlite_master`) igual al de la app, `foreign_key_check` vacío, los campos de
  `ENCRYPTED_COLUMNS` cifrados otra vez y comprobados, `VACUUM` y, por fin,
  `backupDatabaseAsync` sobre la base de la app. Una copia de una versión anterior queda en la
  versión actual; una de una versión más nueva se rechaza.

Correspondencia de tablas con los modelos web:

| Tabla Android | Modelo web | Versión |
|---|---|---|
| `trips` | `Trip` | 1 |
| `suitcases` | `Suitcase` | 9 |
| `flights`, `accommodations`, `activities`, `expenses`, `packing_items`, `documents` | `Flight`, `Accommodation`, `Activity`, `Expense`, `PackingItem`, `Document` | 1 (coordenadas en 5, maleta del objeto en 9) |
| `tasks` | `Task` | 2 |
| `dive_areas`, `dive_sites`, `dive_equipment`, `dive_equipment_service`, `dive_certifications`, `dive_logs` | `DiveArea`, `DiveSite`, `DiveEquipment`, `DiveEquipmentService`, `DiveCertification`, `DiveLog` | 3 (cambios en 4, 7 y 8) |
| `dive_log_equipment` | Relación implícita `DiveLog` y `DiveEquipment` | 3 |
| `dive_log_profile_samples` | `DiveProfileSample` | 4 (NDL en 6) |
| (no existe) | `Destination`, modelos de auth, `Settings`, `MediaClip`, `MediaClipLink`, `MediaSiteOffset` | |

Los borrados siguen la misma idea que en la web: cascada de `trips` a sus hijos y de `dive_logs`
a sus muestras y equipo enlazado, y a nulo de `dive_logs` hacia `trips` y `dive_sites`, de
`dive_sites` hacia `dive_areas` y de `packing_items` hacia `suitcases` (cláusulas `ON DELETE` de
`apps/android/src/db/database.ts`). Al borrar una maleta desde la app, como en la web, sus objetos
quedan sin maleta y desmarcados o se borran con ella (`deleteSuitcase` en
`apps/android/src/db/suitcases.ts`).

## Autenticación (web)

### Proveedores

- Google y GitHub, cada uno solo si sus dos variables están definidas
  (`apps/web/src/lib/auth.config.ts`).
- Enlace por email con Resend, solo si `RESEND_API_KEY` está definida (`apps/web/src/lib/auth.ts`).
- Login de desarrollo (`dev-credentials`), solo si están definidas `DEV_ADMIN_EMAIL` y
  `DEV_ADMIN_PASSWORD` y además `NODE_ENV` no es `production` o `ALLOW_DEV_LOGIN` es `true`
  (`apps/web/src/lib/auth.ts`). Compara email y contraseña en tiempo constante
  (`apps/web/src/lib/timing-safe.ts`). Ese usuario se crea o actualiza como aprobado y
  administrador en cada inicio de sesión (`events.signIn`).
- El mismo login admite un segundo usuario, `tester@dev.local` (id `dev-tester-001`), aprobado y
  no administrador, solo si `DEV_TESTER_PASSWORD` tiene 16 caracteres o más y el login de
  desarrollo está permitido; con él, el proveedor existe aunque falten las variables del
  administrador (`apps/web/src/lib/dev-login.ts`). Lo crean el seed y `events.signIn` como
  `APPROVED`; después solo le vuelven a poner `isAdmin: false`, el nombre y el correo, nunca el
  estado, para que una revocación o una denegación desde `/admin` se mantenga.
- Sesión JWT (`session.strategy` en `apps/web/src/lib/auth.ts`), con el adaptador de Prisma para
  usuarios y cuentas. Si la tabla `Session` llega a escribirse con esta estrategia: Pendiente de
  confirmar.

### Estados de usuario y alta

Estados `PENDING`, `APPROVED` y `DENIED` (enum `UserStatus`, por defecto `PENDING`). Al crearse un
usuario (`events.createUser` en `apps/web/src/lib/auth.ts`):

1. Si su email es el de `ADMIN_EMAIL`, queda aprobado y administrador.
2. Si no, y el registro está abierto (`Settings.registrationOpen`), queda aprobado.
3. Si no, queda pendiente y se avisa al administrador por email (si hay Resend y `ADMIN_EMAIL`).

Un usuario `DENIED` no puede iniciar sesión (`callbacks.signIn`). `PENDING` sí obtiene sesión, pero
el layout protegido lo manda a `/auth/pending`.

### Acceso de agentes (OAuth)

TripPlanner es su propio servidor de autorización OAuth 2.1 para los agentes que acceden por MCP
(`apps/web/src/lib/oauth/`). Clientes públicos, sin secreto, con PKCE S256 obligatorio y sin
registro dinámico: un cliente se registra a mano en `/profile/agents` (`client_id` `tpc_…`) o se
identifica con un documento CIMD, una URL `https` cuyo JSON lo describe.

1. El agente abre `/oauth/authorize` en el navegador. Sin sesión, el proxy manda a
   `/auth/signin?callbackUrl=…` y, al iniciar sesión, se vuelve a la petición.
2. La petición se valida en este orden (`apps/web/src/lib/oauth/authorize.ts`): usuario
   `APPROVED` releído de la base de datos, antes de descargar nada; cliente conocido y
   `redirect_uri` idéntica a una registrada; un cliente manual solo lo autoriza su dueño. Hasta
   aquí los errores son una página propia, sin redirigir. Después vuelven a la `redirect_uri` con
   `error`, `state` e `iss`: `response_type`, PKCE, `resource` y scopes. Por último, como mucho
   10 conexiones activas.
3. La pantalla de consentimiento guarda la petición y un token CSRF. El usuario elige nombre,
   viajes, buceo y permisos; solo se concede lo que el cliente pidió. Al autorizar se crea la
   conexión y un código `tpac_` de un solo uso y 60 segundos (`apps/web/src/lib/oauth/consent.ts`).
4. El agente canjea el código en `/api/oauth/token` con su `code_verifier` y recibe un token de
   acceso `tpat_` de 1 hora y, si pidió `offline_access`, uno de refresco `tprt_` de 90 días. El
   refresco rota: cada uso da un par nuevo, y reutilizar uno ya gastado revoca la conexión
   entera (`apps/web/src/lib/oauth/token-exchange.ts`).
5. Cada token de acceso se comprueba en `apps/web/src/lib/oauth/verify.ts`: vigente, del recurso
   `${AUTH_URL}/api/mcp`, de una conexión sin revocar ni inactiva, de un cliente sin borrar y de un
   usuario `APPROVED` en ese momento. Pasar a pendiente o a denegado no revoca nada; volver a
   aprobado devuelve el acceso. Lo usa la ruta `/api/mcp` en cada llamada
   (`docs/tecnico.md`, "Servidor MCP").

El código, el refresco y la petición de autorización se consumen con un `updateMany`
condicionado (`usedAt` o `consumedAt` nulos y sin caducar) dentro de la transacción que emite o
crea la conexión, y solo se emite con `count === 1`: de dos peticiones simultáneas, solo una gana.
Una conexión sin uso en 90 días cuenta como revocada en cada comprobación y se marca `INACTIVE`
la primera vez que se detecta; no hay proceso programado.

### Programas que sincronizan Diving Log (OAuth, flujo de dispositivo)

1. El programa pide en `/api/oauth/device` un código y enseña el corto.
2. El usuario, con su sesión, lo escribe en `/oauth/device`. Desde ahí el código es suyo: otro usuario
   ya no puede usarlo. Ve qué autoriza y acepta o cancela, con un token CSRF.
3. Al autorizar se crea la conexión, sin viajes y con `dives:import` y `offline_access`. Cuenta en el
   máximo de 10 y se revoca en `/profile/agents`; revocarla borra también su código.
4. El programa, que pregunta en `/api/oauth/token` cada 5 segundos, recibe sus tokens una sola vez.
   Rotan como los demás.

### Dónde se comprueba el acceso

- **Proxy** (`apps/web/src/proxy.ts` con `authorized` de `apps/web/src/lib/auth.config.ts`): exige
  sesión en todo salvo `/auth/*`; solo mira que haya sesión, no el estado. Su `matcher` deja fuera
  `/api` y `/.well-known`. Sin sesión en `/oauth/authorize`, guarda la petición en `callbackUrl`;
  la página de inicio de sesión la vuelve a comprobar en cada una de sus cuatro server actions
  (`apps/web/src/app/auth/signin/actions.ts` con `apps/web/src/lib/oauth/callback-url.ts`): solo
  una ruta relativa a `/oauth/authorize?` o exactamente `/oauth/device`; si no, `/dashboard`.
- **Consentimiento** (`apps/web/src/app/oauth/authorize/`): fuera del layout protegido, relee el
  estado del usuario. Su server action usa `requireUser` y solo acepta una petición del propio
  usuario, sin caducar ni usar y con su token CSRF.
- **Código de un programa** (`apps/web/src/app/oauth/device/`): fuera del layout protegido, relee el
  estado del usuario al abrirla y, con `requireUser`, en sus dos server actions. La segunda exige ser
  quien escribió el código y su token CSRF.
- **Pendiente de Diving Log** (`apps/web/src/actions/dive-import-items.ts`, con
  `apps/web/src/lib/services/dive-import-items.ts`): la lista, lo que se le parece y los viajes posibles
  llevan el usuario de la sesión en el `where`, igual que resolver. Se reclama con un `updateMany`
  condicionado a `PENDING`: de dos a la vez, una no encuentra nada. El viaje elegido tiene que estar
  entre los posibles, calculados otra vez.
- **Conexiones de agentes** (`apps/web/src/actions/agents.ts`): revocar y borrar un cliente van con
  el usuario de la sesión en el `where`; con el ID de otro no encuentran nada.
- **Restaurar** (`restoreAgentDeletion` en `apps/web/src/actions/agents.ts`, con
  `apps/web/src/lib/services/restore.ts`): la entrada se busca con `{ id, userId, action:
  "DELETED", restoredAt: null }` de los últimos 90 días. La fila se crea con el `userId` del actor,
  nunca con el del `snapshot`, y la de un viaje solo si su `tripId` es de un viaje del usuario. La
  entrada se marca con un `updateMany` condicionado a `restoredAt: null` en la misma transacción
  que la crea: dos a la vez restauran una vez.
- **Sugerencias** (`apps/web/src/actions/suggestions.ts`, con
  `apps/web/src/lib/services/suggestions.ts`): Aceptar y Descartar son un `updateMany` con `{ id,
  tripId, status: "PENDING", trip: { userId } }` del usuario de la sesión, y Aceptar solo crea el
  elemento si marca una, en la misma transacción.
- **Layout protegido** (`apps/web/src/app/(app)/layout.tsx`): lee el usuario en la base de datos y
  redirige si no existe o está `DENIED`, si está `PENDING` o si no tiene nombre.
- **Páginas de un viaje** (`apps/web/src/app/(app)/trips/[tripId]/**/page.tsx`): comparan el
  `userId` del viaje con la sesión y devuelven 404 si no coincide.
- **Páginas de buceo** (`apps/web/src/app/(app)/dives/**/page.tsx`): llaman a `requireUser` y
  filtran por `userId`.
- **Server Actions** (`apps/web/src/actions/`): `requireUser`
  (`apps/web/src/lib/action-auth.ts`) vuelve a leer el estado en la base de datos en cada petición,
  porque el JWT puede tener hasta 30 días; `DENIED` va a error y `PENDING` a `/auth/pending`.
  Las acciones de viajes, de sus secciones y de buceo crean con él el actor web (`webActor()`,
  `apps/web/src/lib/services/actor.ts`) y delegan en la capa de servicio; un viaje que no es del
  usuario sigue redirigiendo a `/trips`. La importación IA, copiar el equipaje de otro viaje y las
  maletas siguen con `requireTripOwner` (mismo fichero). `apps/web/src/actions/admin.ts` y
  `apps/web/src/actions/media.ts` tienen su propia comprobación: sesión y `isAdmin` en base de
  datos, sin mirar el estado.
- **Capa de servicio** (`apps/web/src/lib/services/`): no lee la sesión; recibe un `Actor`, web o
  de agente, y comprueba la propiedad en `access.ts`:
  - `requireTrip` busca el viaje con `{ id, userId }` del actor y, con un agente, exige además que
    esté en su conexión (todos los viajes o la lista). Si no, `NotFoundError`, la misma respuesta
    que con un ID que no existe.
  - Los elementos de un viaje se escriben con `{ id, tripId }` y lo de buceo con `{ id, userId }`;
    un `where` que no encuentra nada da `NotFoundError` sin escribir.
  - Referencias de buceo de entrada (`tripId`, `diveSiteId`, `diveAreaId`, `equipmentIds`): con el
    actor web, una ajena se guarda como `null`, como siempre; con un agente da `NotFoundError`. El
    viaje de una inmersión también pasa por la conexión del agente, y para cambiarlo o quitarlo,
    el viaje actual tiene que estar en ella.
- **Rutas de API** (`apps/web/src/app/api/`):
  - `auth/[...nextauth]/route.ts`: los manejadores de NextAuth.
  - `dives/import/route.ts`: exige que `Origin` coincida con `Host` y llama a `requireUser`.
  - `health/route.ts`: no comprueba sesión; responde el estado de la base de datos.
  - `oauth/token/route.ts` y `oauth/revoke/route.ts`: no usan sesión; la credencial es el
    código con su `code_verifier`, el token de refresco o el token a revocar, del mismo
    `client_id`.
  - `oauth/device/route.ts`: pública, solo para el cliente de los programas y su permiso.
  - `dives/sync/route.ts`: no usa sesión; la credencial es un token de acceso ligado a esa ruta y con
    `dives:import` (`verifyImportToken`). Rechaza un `Origin` ajeno y el token en la dirección. Todo se
    lee y se escribe con el usuario de la conexión.
  - `mcp/route.ts`: no usa sesión; la credencial es el token de acceso de la cabecera
    `Authorization`, comprobado en cada llamada como dice el paso 5 de arriba. Cada herramienta
    trabaja con el actor de agente de esa conexión sobre la capa de servicio, y antes de ejecutar
    nada la ruta rechaza las herramientas cuyos scopes no tiene la conexión.
- **Lecturas de los agentes** (`apps/web/src/lib/services/trip-reads.ts` y `dive-reads.ts`): cada
  consulta lleva el usuario del actor; `list_trips`, además, la lista de viajes de la conexión, y
  una inmersión de un viaje fuera de ella solo enseña su `tripId`. `list_suggestions` busca con
  `{ grantId, trip: { userId } }` de la conexión y, sin "todos los viajes", su lista.
- **Borrados de los agentes** (`auditedDelete` en `apps/web/src/lib/services/audit.ts`): en una
  transacción, bloquean la fila de la conexión (`SELECT … FOR UPDATE` con `$queryRaw` de
  plantilla), cuentan sus borrados de las últimas 24 horas y, con 20, no borran. Así dos borrados
  a la vez de la misma conexión van uno detrás de otro y el segundo ve el primero.
- **Marca y registro en las páginas** (`apps/web/src/lib/agent-labels.ts`,
  `apps/web/src/lib/agent-audit.ts`): los nombres de las conexiones se buscan solo entre las del
  usuario, y el filtro por conexión del registro, también: una ajena da la lista vacía.
- **Metadatos OAuth** (`apps/web/src/app/.well-known/`): públicos, sin sesión.

### Administración

La página `apps/web/src/app/(app)/admin/page.tsx` y las acciones de `apps/web/src/actions/admin.ts`
exigen `isAdmin`. Permiten aprobar, denegar (no a un administrador), devolver a pendiente (no a un
administrador) y abrir o cerrar el registro (`Settings.registrationOpen`). No hay acción para
conceder o quitar `isAdmin`.
