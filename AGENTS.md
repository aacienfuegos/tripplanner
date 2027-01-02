<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# TripPlanner — Monorepo

Dos aplicaciones que comparten lógica de importación IA:
- **`apps/web`** — Webapp Next.js 16 (PostgreSQL + Prisma 7 + NextAuth v5)
- **`apps/android`** — App Expo/React Native (SQLite local, sin auth, con límite free/pro)
- **`packages/shared`** — Schemas Zod e importación IA compartidos

## Estructura del monorepo

```
tripplanner/
├── apps/
│   ├── web/             # Next.js app (ver sección WEB más abajo)
│   └── android/         # Expo app (ver sección ANDROID más abajo)
├── packages/
│   └── shared/          # @tripplanner/shared — fuente de verdad para:
│       ├── import-schemas.ts   # Zod schemas de las 6 secciones
│       ├── import-prompt.ts    # Generador de prompts para la IA
│       ├── country-names.ts    # Códigos ISO 3166-1 ↔ nombre, en ES y EN
│       ├── currencies.ts       # Catálogo de monedas
│       └── index.ts            # Re-exporta todo
├── docker/              # Entrypoints Docker (web)
├── docker-compose.*.yml # Configs Docker (web)
├── .github/workflows/   # CI/CD (web)
└── package.json         # Workspace root (workspaces: apps/web, apps/android, packages/*)
```

**Ambas apps usan React 19** — no hay conflicto de versiones. `apps/android` está en el workspace npm junto con `apps/web`. Los comandos de la web se ejecutan desde la raíz con `--workspace=apps/web`; los de Android desde `apps/android/` directamente (Expo CLI).

## Paquete compartido (`packages/shared`)

Importar desde `@tripplanner/shared` en ambas apps:
```ts
import { importPayloadSchema, ImportPayload, generateImportPrompt } from "@tripplanner/shared";
```

Los alias TypeScript están configurados en `tsconfig.json` de cada app:
```json
"paths": {
  "@tripplanner/shared": ["../../packages/shared/index.ts"]
}
```

---

## WEB (`apps/web`)

### Stack y versiones críticas

| Tecnología | Versión | Breaking changes relevantes |
|---|---|---|
| Next.js | 16.3.x | `middleware.ts` → `proxy.ts`, export `proxy` no `middleware` |
| Prisma | 7.x | `url` eliminado de `schema.prisma`; va en `prisma.config.ts`. Requiere driver adapter (`@prisma/adapter-pg`) |
| NextAuth | v5 beta | Split edge/node: `auth.config.ts` (edge-safe) + `auth.ts` (Node+Prisma) |
| shadcn/ui | 4.21.x | Usa `@base-ui/react` en vez de Radix. **`asChild` NO existe**. Usar `buttonVariants()` + `<Link>` |

### Comandos de desarrollo (ejecutar desde la raíz del repo)

```bash
# Dev server web
npm run dev:web          # equivale a: cd apps/web && npm run dev

# Tests y tipos (desde raíz)
npm test --workspace=apps/web
cd apps/web && npx tsc --noEmit

# Base de datos (desde apps/web/)
cd apps/web
npx prisma migrate dev    # aplicar migraciones + generar cliente
npx prisma db seed        # cargar datos de prueba
npx prisma studio         # explorar la DB en el navegador

# O desde la raíz con workaround de path:
npm run -w apps/web prisma migrate dev
```

### Autenticación local (dev)

`next dev` solo carga `.env*` desde `apps/web/` (no desde la raíz del monorepo). Copiar `apps/web/.env.example` a `apps/web/.env` (gitignored) y rellenar `DATABASE_URL`, `AUTH_SECRET`, etc.

El formulario "Dev Login" en `/auth/signin` se activa solo si `DEV_ADMIN_EMAIL`/`DEV_ADMIN_PASSWORD` (o `DEV_TESTER_PASSWORD`, ver abajo) están definidas en `apps/web/.env` (y `NODE_ENV !== "production"`). Dejar las tres vacías para desactivarlo. Valores típicos en desarrollo:
- Email: `admin`
- Password: `admin`
- User ID fijo: `dev-local-user-001`

El usuario dev se crea automáticamente en la DB en el primer login (`events.signIn` en `auth.ts`).

Usuario de pruebas no administrador, por el mismo formulario: `tester@dev.local` (id `dev-tester-001`), con la contraseña de `DEV_TESTER_PASSWORD`. Mínimo 16 caracteres: más corta o vacía cuenta como no definida y no entra. Funciona aunque falten las variables del admin, solo donde el Dev Login está permitido, y lo crean como aprobado el seed y el primer login; su revocación, en `docs/tecnico.md` ("Usuario de pruebas del login de desarrollo"). La lógica común está en `src/lib/dev-login.ts`.

### Arquitectura de archivos clave (apps/web)

```
apps/web/
├── src/
│   ├── app/
│   │   ├── (app)/          # Rutas protegidas (layout con navbar + guard de auth)
│   │   │   ├── dashboard/
│   │   │   ├── admin/, profile/, onboarding/
│   │   │   ├── dives/      # Módulo de buceo: inmersiones, sites (+areas),
│   │   │   │               # equipment, certificaciones, stats
│   │   │   └── trips/[tripId]/ # Secciones: flights, accommodations, activities,
│   │   │                       # expenses, packing, documents, destinations,
│   │   │                       # dives, tasks, map, edit
│   │   ├── api/            # auth/[...nextauth], dives/import
│   │   └── auth/           # signin, error, pending (rutas públicas)
│   ├── actions/            # Server Actions para CRUD. Los de viaje hacen requireTripOwner()
│   ├── components/
│   │   ├── import/         # Wizard de importación vía IA
│   │   │   ├── ImportTrigger.tsx
│   │   │   ├── ImportWizard.tsx
│   │   │   ├── PromptStep.tsx
│   │   │   ├── UploadStep.tsx
│   │   │   └── ReviewStep.tsx
│   │   ├── dive-import/    # Import de logbook desde Diving Log (SQLite)
│   │   ├── dives/, map/    # Módulo de buceo y mapas (Leaflet + MapLibre)
│   │   ├── layout/         # Navbar
│   │   ├── trips/          # Formularios de viaje
│   │   └── ui/             # shadcn/ui components
│   ├── lib/
│   │   ├── auth.config.ts  # Configuración NextAuth edge-safe (sin Prisma)
│   │   ├── auth.ts         # NextAuth completo con PrismaAdapter + dev credentials
│   │   ├── prisma.ts       # Singleton PrismaClient con PrismaPg adapter
│   │   ├── schemas.ts      # Schemas Zod compartidos entre actions y tests
│   │   ├── divinglog-parser.ts  # Lectura del SQLite de Diving Log
│   │   ├── dive-*.ts       # Numeración, estadísticas, perfil y tipos de inmersión
│   │   ├── geocoding.ts    # Geocodificación de items del viaje para el mapa
│   │   └── locale.ts       # i18n español/inglés
│   └── proxy.ts            # Next.js 16: reemplaza middleware.ts
├── prisma/
│   ├── schema.prisma       # Trip, Destination, Flight, Accommodation, Activity,
│   │                       # Document, Expense, Task, PackingItem, DiveArea,
│   │                       # DiveSite, DiveLog, DiveProfileSample, DiveEquipment,
│   │                       # DiveEquipmentService, DiveCertification, User, Settings
│   └── migrations/         # Historial de migraciones SQL
├── Dockerfile              # Build context = monorepo root; incluye packages/shared
└── Dockerfile.dev          # Dev con hot-reload

# Infraestructura (en la raíz del monorepo)
.github/workflows/
├── ci.yml                  # PRs a develop/main: type check, tests, audit, build, smoke test, imagen y migraciones sin red
├── android-ci.yml          # PRs a develop/main que tocan Android: compila la app y la prueba en un emulador
├── hotfix.yml              # PRs hotfix/* a main: construye, prueba y publica :hotfix-<árbol>
├── deploy-staging.yml      # Push a develop → build + push ghcr.io/.../tripplanner:staging
├── deploy-production.yml   # Push a main → promueve la imagen del hotfix o la construye y prueba (:latest)
└── android-apk.yml         # Push a develop/main (o a mano) → APK firmadas en las pre-releases apk-develop/apk-main
.github/actions/probar-imagen/  # Arranca una imagen y le pasa Trivy, las migraciones sin red y las e2e
scripts/android-ci/         # Lo que ejecuta android-ci.yml: compilar.sh, emulador.sh y prueba.mjs (con equipaje.mjs y viajes.mjs)
docker/
├── entrypoint.sh           # Prod: prisma migrate deploy + next start (WORKDIR=/app/apps/web)
└── entrypoint.dev.sh       # Dev: prisma generate + migrate + next dev
docker-compose.dev.yml      # Desarrollo local (context: monorepo root, dockerfile: apps/web/Dockerfile.dev)
docker-compose.prod.yml     # Producción: imagen :latest, puerto 3000
docker-compose.staging.yml  # Staging: imagen :staging, puerto 3001
```

### Patrones importantes (web)

#### Links con estilos de botón (shadcn 4.x)
```tsx
// CORRECTO — @base-ui no tiene asChild
import { buttonVariants } from "@/components/ui/button";
import Link from "next/link";
<Link href="/ruta" className={buttonVariants({ variant: "outline" })}>Texto</Link>

// INCORRECTO — no funciona en esta versión
<Button asChild><Link>...</Link></Button>
```

#### Select — onValueChange (shadcn 4.x / @base-ui/react)
```tsx
// CORRECTO — @base-ui pasa string | null, hay que filtrar el null
<Select value={value} onValueChange={(v) => v !== null && setValue(v)}>

// INCORRECTO — falla en build: Dispatch<SetStateAction<string>> no acepta null
<Select value={value} onValueChange={setValue}>
```

#### Server Actions
```ts
// Todas las actions privadas siguen este patrón:
async function requireTripOwner(tripId: string) {
  const session = await auth();
  if (!session?.user?.id) redirect("/auth/signin");
  const trip = await prisma.trip.findUnique({ where: { id: tripId }, select: { userId: true } });
  if (!trip || trip.userId !== session.user.id) redirect("/trips");
}
```

#### Proxy (auth middleware) — Next.js 16
```ts
// src/proxy.ts — NO importar Prisma aquí (edge runtime)
export async function proxy(request: NextRequest) { return auth(request as any); }
export const config = { matcher: [...] };
```

#### redirect() en server actions — Next.js
`redirect()` lanza un error especial que los bloques `catch` capturan:
```ts
import { isRedirectError } from "next/dist/client/components/redirect-error";
try {
  await someAction(formData);
} catch (error) {
  if (isRedirectError(error)) throw error; // dejar pasar el redirect
  toast.error("Error");
}
```

#### Después de cualquier `prisma migrate dev`
Siempre ejecutar también `npx prisma generate` — la migración actualiza la DB pero no el cliente TypeScript.

### Entornos web

| Entorno | URL | Rama | Deploy |
|---|---|---|---|
| Local | `http://localhost:3000` | cualquiera | `npm run dev:web` |
| Staging | `https://staging.TU_DOMINIO` | `develop` | Automático al hacer push a `develop` |
| Producción | `https://TU_DOMINIO` | `main` | Manual: por digest atestado, con un plan que aprueba Andrés en el host (`projects/tripplanner.md` de homelab-docs) |

---

## ANDROID (`apps/android`)

### Stack

Los paquetes `expo-*` van versionados con el número del SDK, así que todos son
`~58.x` — no son versiones independientes que se puedan subir por separado.

| Tecnología | Versión |
|---|---|
| Expo SDK | 58 |
| expo-router | ~58.1.x (file-based routing, como Next.js) |
| expo-sqlite | ~58.0.x (DB local; usa WebAssembly en web — solo Android) |
| react-native-reanimated | 4.7.1 (babel plugin: `react-native-worklets/plugin`) |
| react-native-worklets | 0.13.3 (nuevo en reanimated v4 — no el de reanimated v3) |
| NativeWind | 4.2.x (Tailwind para React Native) |
| React | 19.3.0 exacto (pinned — debe coincidir con react-native-renderer interno) |
| React Native | 0.88.2 |

**Nota crítica:** `react@19.3.0` está pinned exacto en el root `package.json` via `overrides` + dep directa. react-native@0.88.2 bundlea su propio react-native-renderer — si la versión de React instalada difiere, la app arranca en negro sin error claro.

**Las versiones las manda el SDK, no Dependabot:** `node_modules/expo/bundledNativeModules.json` fija gesture-handler, reanimated, webview, async-storage, screens y safe-area-context. Comprobar con `npx expo install --check` antes de tocar cualquiera de esos paquetes; se actualizan con `npx expo install --fix` al subir de SDK. Ojo: hoy ese `--fix` deja dos copias de react-native en el árbol (ver issue #304).

**Web no soportada:** expo-sqlite usa `Atomics.wait()` en el hilo principal, bloqueado por W3C en navegadores. `src/db/database.web.ts` es un stub que no-op; `app/_layout.tsx` muestra un mensaje informativo en web. La app está diseñada para Android únicamente.

### Comandos

```bash
# Instalar dependencias de todo el monorepo (desde raíz)
npm install

# Dev server Android — ejecutar desde apps/android/
cd apps/android
npx expo start          # QR para Expo Go en el móvil
npx expo start --android  # abre emulador Android directamente

# Build nativo real contra un emulador/dispositivo (no Expo Go) — variante
# full por defecto (APP_VARIANT sin definir cae a "full", ver más abajo)
npm run android
npm run android:full          # equivalente, explícito
npm run android:dive-public   # variante Sub

# Build para distribución (necesita cuenta EAS) — perfiles en eas.json
npm run build:android:full-sync     # store, con sync
npm run build:android:full-nosync   # interno, sin sync
npm run build:android:dive-public   # store, app "Sub"
```

### Arquitectura de archivos clave (apps/android)

```
apps/android/
├── app/                        # expo-router: rutas basadas en ficheros (como Next.js)
│   ├── _layout.tsx             # Root: inicializa SQLite + ProContext + SafeAreaProvider
│   ├── index.tsx               # Redirect → /trips o /dives según APP_VARIANT
│   ├── settings.tsx            # Ajustes + toggle isPro (DEV) + botón "Actualizar a Pro"
│   ├── dives/                  # Módulo de buceo (paridad con la web)
│   │   ├── _layout.tsx         # Stack navigator del módulo
│   │   ├── index.tsx           # Lista de inmersiones
│   │   ├── dive-detail.tsx     # Detalle con perfil, temperatura y NDL
│   │   ├── sites.tsx, site-detail.tsx        # Dive sites agrupados por área
│   │   ├── equipment.tsx, equipment-detail.tsx  # Inventario + mantenimiento
│   │   ├── certifications.tsx
│   │   └── stats.tsx
│   └── trips/
│       ├── _layout.tsx         # Stack navigator para trips
│       ├── index.tsx           # Lista de viajes (con gate free/pro)
│       ├── new.tsx             # Formulario crear viaje
│       └── [id]/
│           ├── _layout.tsx     # Tabs de las secciones del viaje (el resto, en more)
│           ├── index.tsx       # Vuelos (tab por defecto)
│           ├── accommodations.tsx
│           ├── activities.tsx
│           ├── expenses.tsx
│           ├── packing.tsx
│           ├── documents.tsx
│           ├── dives.tsx
│           ├── tasks.tsx
│           ├── map.tsx
│           ├── edit.tsx
│           └── more.tsx
├── src/
│   ├── db/                     # Capa de datos SQLite (sin ORM, SQL directo)
│   │   ├── database.ts         # Inicialización + migraciones versionadas (PRAGMA user_version)
│   │   ├── trips.ts            # CRUD trips + countTrips()
│   │   ├── flights.ts          # CRUD vuelos + bulkCreateFlights()
│   │   ├── accommodations.ts   # CRUD alojamientos + bulk
│   │   ├── activities.ts       # CRUD actividades + bulk
│   │   ├── expenses.ts         # CRUD gastos + togglePaid() + sumExpenses()
│   │   ├── packing.ts          # CRUD maleta + togglePacked() + bulk
│   │   ├── documents.ts        # CRUD documentos + bulk
│   │   ├── tasks.ts            # CRUD tareas del viaje
│   │   ├── dive-logs.ts, dive-sites.ts, dive-areas.ts,
│   │   ├── dive-equipment.ts, dive-certifications.ts   # Módulo de buceo
│   │   ├── seed.ts             # Dataset de prueba en cada arranque dev
│   │   └── import.ts           # bulkImport() + checkDuplicates() — port del web action
│   ├── contexts/
│   │   └── ProContext.tsx      # isPro flag + FREE_TRIP_LIMIT = 1
│   ├── i18n/                   # Traducciones ES/EN
│   ├── crypto/, lib/           # Utilidades compartidas de la app
│   └── components/
│       ├── ModuleSwitcherHeader.tsx  # Cambio entre módulos Trips y Dives
│       ├── DiveProfileChart.tsx, DiveSitesMapModal.tsx
│       ├── forms/              # Inputs compartidos (fecha, país)
│       └── import/             # Wizard de importación IA (3 pasos)
│           ├── ImportWizard.tsx # Modal contenedor (step state + payload)
│           ├── PromptStep.tsx   # Paso 1: genera prompt + botón copiar portapapeles
│           ├── PasteStep.tsx    # Paso 2: pegar JSON + validar con Zod
│           └── ReviewStep.tsx   # Paso 3: preview checkboxes + detección duplicados + import
├── app.config.ts                # Config Expo dinámica — resuelve APP_VARIANT/SYNC_ENABLED
├── eas.json                     # Perfiles de build: full-sync, full-nosync, dive-public
├── assets/
│   ├── full/                   # icon.png, adaptive-icon.png, splash-icon.png de TripPlanner
│   └── sub/                    # mismo set para la variante pública Sub (buceo)
├── babel.config.js             # NativeWind + JSX source
├── metro.config.js             # Monorepo support: watchFolders + nodeModulesPaths
├── tailwind.config.js          # Content paths para NativeWind
├── global.css                  # @tailwind base/components/utilities
└── tsconfig.json               # Extends expo/tsconfig.base + paths para @/ y @tripplanner/shared
```

### Modelo free/pro

- **Free:** máx. 1 viaje (`FREE_TRIP_LIMIT` en `src/lib/pro-limits.ts`, reexportado por `ProContext.tsx`)
- **Pro:** viajes ilimitados
- **Activación:** `isPro` flag en `ProContext.tsx`
  - En DEV: toggle visible en `settings.tsx` con `__DEV__`, y en la APK de develop de TripPlanner (no en la de Sub: `src/lib/dev-tools.ts`)
  - En producción: TODO — integrar Google Play Billing (`expo-in-app-purchases`)
    1. Instalar `expo-in-app-purchases`
    2. Reemplazar el `useState(false)` en `ProContext.tsx` por verificación del estado de compra
    3. El resto de la app (gate en `trips/index.tsx`, botón en `settings.tsx`) no necesita cambios

### Variantes de build (APP_VARIANT / SYNC_ENABLED)

TripPlanner Android tiene dos módulos integrados (Trips + Dives, con `ModuleSwitcherHeader`
para cambiar entre ambos). Se compilan **3 variantes** de la misma base de código sin
duplicarla, resueltas en build time por `app.config.ts` a partir de dos variables de entorno:

- `APP_VARIANT`: `full` | `dive-public` — controla nombre, `android.package`, icono/adaptive-icon/
  splash (identidad de store) y el módulo por defecto en `app/index.tsx` (`/trips` vs `/dives`).
- `SYNC_ENABLED`: `true` | `false` — controla si el código de sync con la web (aún no existe) se
  importa/renderiza. No afecta identidad ni build variant de Android, solo comportamiento en runtime
  vía `Constants.expoConfig.extra.syncEnabled`.

Los dos módulos (Trips y Dives) se compilan siempre en las tres variantes — la diferencia es solo
identidad + ruta por defecto + sync, no scope de features:

| Variante          | `APP_VARIANT`  | `SYNC_ENABLED` | Nombre      | Package                      | Ruta por defecto | Perfil EAS       |
|-------------------|----------------|----------------|-------------|-------------------------------|-------------------|-------------------|
| Full, con sync     | `full`         | `true`         | TripPlanner | `com.aacienfuegos.tripplanner`| `/trips`          | `full-sync`       |
| Full, sin sync      | `full`         | `false`        | TripPlanner | `com.aacienfuegos.tripplanner`| `/trips`          | `full-nosync`     |
| Pública (buceo)     | `dive-public`  | `false`        | Sub         | `com.aacienfuegos.sub`        | `/dives`          | `dive-public`     |

Las APK de GitHub (`.github/workflows/android-apk.yml`) salen de las mismas variantes, sin sync, con
una tercera variable, `APP_CHANNEL`, que añade un sufijo al paquete y, en develop, " dev" al nombre:

| APK de GitHub      | `APP_VARIANT`  | `APP_CHANNEL`  | Nombre          | Package                                 |
|--------------------|----------------|----------------|-----------------|-----------------------------------------|
| TripPlanner dev    | `full`         | `develop`      | TripPlanner dev | `com.aacienfuegos.tripplanner.develop`  |
| Sub dev            | `dive-public`  | `develop`      | Sub dev         | `com.aacienfuegos.sub.develop`          |
| TripPlanner (main) | `full`         | `main`         | TripPlanner     | `com.aacienfuegos.tripplanner.main`     |
| Sub (main)         | `dive-public`  | `main`         | Sub             | `com.aacienfuegos.sub.main`             |

Los paquetes sin sufijo son solo para Play (y el build local): Play firma con su propia clave, y
con el mismo paquete y otra firma Android no instala una encima de la otra. Sin `APP_CHANNEL`
(build local y perfiles de EAS) el paquete sale sin sufijo, como siempre. `APP_BUILD_NUMBER` fija
`versionCode` y `versionName` (`1.0.<n>`) y `APP_COMMIT`, el commit que muestra Ajustes; sin ellas,
"1.0.0". Un valor no válido de `APP_CHANNEL` o `APP_BUILD_NUMBER` hace fallar `app.config.ts`.

`full` se usa como nombre de variante (en vez de `personal`) para quedar abierto a que en el
futuro haya más de una variante completa. Ambos package IDs son provisionales — la app aún no
está publicada en Play Store, se pueden renombrar sin coste.

Assets por variante en `apps/android/assets/<variant>/` (`full/` o `sub/`), generados desde SVG
fuente con un pipeline de composición (fondo con gradiente + glyph blanco embebido) — no se
generan a mano en cada cambio, ver histórico de PRs de #290.

Local: `npm run android:full` / `npm run android:dive-public` (equivalen a
`APP_VARIANT=... expo run:android`, cada uno regenera el proyecto nativo con `expo prebuild`
porque cambia `android.package`). Build de distribución: `npm run build:android:<perfil>`
(usa los perfiles de `eas.json`).

### APK de develop y main (descarga directa)

Cada push a `develop` o `main` publica las dos APK de esa rama, firmadas, en una pre-release de
GitHub con etiqueta fija. Enlaces:

- develop: `https://github.com/aacienfuegos/tripplanner/releases/tag/apk-develop`
  (`…/releases/download/apk-develop/TripPlanner-dev.apk` y `…/Sub-dev.apk`)
- main: `https://github.com/aacienfuegos/tripplanner/releases/tag/apk-main`
  (`…/releases/download/apk-main/TripPlanner.apk` y `…/Sub.apk`)

Obtainium: una entrada por APK con la URL del repo, "Include prereleases" y "Use release title as
version" activados, filtro de títulos `^develop ` (o `^main `) y filtro de APK
`^TripPlanner-dev\.apk$` (o el que toque). La clave de firma (una para las cuatro apps) vive en el
`environment` `android-firma` y en el gestor de Andrés; cómo se genera, se guarda, se compara su
huella y se sustituye, y los pasos de Obtainium completos, en `docs/tecnico.md`, "APK de Android".
Las APK de develop llevan en Ajustes la sección de desarrollo (datos de prueba y, en TripPlanner
dev, el interruptor de Pro); las de `main`, no.

### Base de datos SQLite (Android)

La DB se inicializa en `app/_layout.tsx` → `initDatabase()` (llamada una sola vez al arrancar).

**Migraciones**: sistema versionado con `PRAGMA user_version`:
```ts
// db/database.ts
const { user_version } = db.getFirstSync('PRAGMA user_version')!;
if (user_version < 1) {
  db.execSync(`CREATE TABLE IF NOT EXISTS trips (...); PRAGMA user_version = 1;`);
}
// Para añadir una nueva migración, encadenar con la siguiente versión:
// if (user_version < 10) { db.execSync(`ALTER TABLE ...; PRAGMA user_version = 10;`); }
```

La DB va por la **versión 9** (la 5 añade coordenadas a los alojamientos para el
mapa; el resto de la 4 a la 8 son del módulo de buceo; la 9 añade las maletas del
equipaje: tabla `suitcases` y columna `packing_items.suitcase_id`). Nunca editar una migración
ya publicada: las instalaciones existentes no la vuelven a ejecutar.

**Convención de columnas:** snake_case (`trip_id`, `start_date`, `flight_number`). Los tipos TypeScript usan el mismo snake_case para mantenerse alineados con SQLite.

### Import wizard (Android)

Mismo flujo que la web pero adaptado a móvil:
1. `PromptStep` genera el prompt con `generateImportPrompt()` del shared package y lo copia al portapapeles via `expo-clipboard`
2. El usuario pega en Claude/ChatGPT/Gemini y copia el JSON resultante
3. `PasteStep` valida con `importPayloadSchema.safeParse()` del shared package
4. `ReviewStep` detecta duplicados con `checkDuplicates()` de `src/db/import.ts` e importa con `bulkImport()`

`src/db/import.ts` es un port de `apps/web/src/actions/import.ts` — si se cambia el algoritmo de fuzzy matching, actualizar ambos.

---

## Cómo añadir una nueva sección (p.ej. "Transfers")

Afecta a ambas apps. Una sola rama/PR debería cubrir los 9 pasos:

### 1. Shared (`packages/shared/`)
- `import-schemas.ts` → añadir `importTransferSchema` y `ImportTransfer`
- `importPayloadSchema` → añadir `transfers: z.array(importTransferSchema).optional().default([])`
- `import-prompt.ts` → añadir el bloque de la sección al `SCHEMA:` del prompt

### 2. Web (`apps/web/`)
- `src/actions/import.ts` → añadir en `bulkImport()` (array tipado `Prisma.TransferCreateManyInput[]`) y en `checkDuplicates()`
- `prisma/schema.prisma` → nuevo modelo `Transfer` → `npx prisma migrate dev`
- Nueva ruta `src/app/(app)/trips/[id]/transfers/` → página web
- `src/components/import/ReviewStep.tsx` → añadir entrada en `SECTION_CONFIG` y case en `ItemSummary`
- `src/__tests__/import-schemas.test.ts` → añadir tests del nuevo schema

### 3. Android (`apps/android/`)
- `src/db/database.ts` → añadir tabla `transfers` en la siguiente versión de migración (incrementar `user_version`)
- `src/db/transfers.ts` → crear el CRUD + `bulkCreateTransfers()`
- `src/db/import.ts` → añadir en `bulkImport()` y `checkDuplicates()`
- `app/trips/[id]/transfers.tsx` → nueva pantalla con lista + botón "Importar vía IA"
- `app/trips/[id]/_layout.tsx` → añadir nuevo tab con icono
- `src/components/import/ReviewStep.tsx` → añadir en `SECTION_LABELS`, `SECTION_ICONS` e `itemLabel()`

---

## Workflow de desarrollo

### Estrategia de ramas

```
feat/nombre-N  ──PR──►  develop  ──PR──►  main
                              │                  │
                           staging            producción
                     (imagen :staging)    (imagen :latest)
                       auto-deploy        deploy manual
```

- Nunca trabajar directo en `develop` ni en `main` — branch protection activa.
- Usar prefijo convencional en el título del PR (`feat:`, `fix:`, `refactor:`): es lo que
  acaba como mensaje del commit.

**Estrategia de merge — depende del PR:**

| PR | Estrategia |
|---|---|
| `feat/*` → `develop` | **Squash** |
| `develop` → `main` (release) | **Merge commit** |
| `hotfix/*` → `main` (ver "Hotfix") | **Squash** |
| `main` → `develop` (tras un hotfix o cherry-pick en main) | **Merge commit** |

Squash en las features mantiene `develop` a un commit por feature. En los PRs entre
ramas largas hace justo lo contrario de lo que hace falta: al aplanar la historia,
`main` nunca llega a ser descendiente de `develop`, así que cada release vuelve a
divergir y los conflictos reaparecen — pasó en septiembre de 2026 con `CLAUDE.md`,
que llevaba tres bloques divergentes desde cherry-picks que nunca volvieron a
`develop`. Con merge commit, `main` contiene la historia de `develop` y el release
siguiente no puede entrar en conflicto.

Corolario: si algo entra directo en `main` (hotfix, cherry-pick), devolverlo a
`develop` con un PR `main → develop` **en el momento**, no "cuando toque".

### Hotfix

Para un arreglo urgente de seguridad en producción cuando `develop` lleva cambios sin soltar. Si
`develop` es igual a `main`, el arreglo va a `develop` y se suelta como una release normal.

- **Rama y PR.** `hotfix/<nombre>-<N>` desde `origin/main`, con PR a `main` en borrador. Antes de
  mergear, la rama tiene que estar sobre la cabeza de `main`: si no, el árbol cambia y la imagen
  probada no se promueve.
- **Qué entra.** El arreglo mínimo (la imagen base, la dependencia afectada o el parche), las
  excepciones temporales de `scripts/audit-exceptions.json` que pidan los gates de `main`, con
  caducidad de cinco semanas como mucho, y la línea de `docs/` que cambie. Cada hotfix cambia
  `scripts/hotfix-comprobar.sh` para exigir sobre la imagen la versión corregida o que cada entrada
  vulnerable esté cerrada.
- **Qué no entra.** Otras actualizaciones, features, refactors y cambios de esquema. Si el arreglo
  exige una migración, lo dice su plan y lo acepta Andrés.
- **Qué hace la CI.** `hotfix.yml` construye la imagen, la prueba (Trivy, arranque real y e2e) y la
  publica como `:hotfix-<árbol>`. Al mergear, `deploy-production.yml` promueve ese mismo digest a
  `latest` si el árbol de `main` es el mismo; si no, construye otra y la prueba en el mismo run. No
  se despliega sin ese run en verde. Detalle en `docs/tecnico.md`, "Despliegue".
- **Vuelta a `develop`, el mismo día.** Rama `sync/main-a-develop-<N>` desde `origin/develop`,
  `git merge origin/main` sin rebase, fuera las excepciones que `develop` ya no necesite, y PR a
  `develop` con merge commit.

### Pasos para cada feature (web)

1. Crear issue en GitHub con labels
2. Crear rama desde `develop`: `feat/nombre-issue-N`
3. Implementar los cambios
4. `cd apps/web && npx tsc --noEmit` — sin errores de tipos
5. `npm test --workspace=apps/web` — 327 tests pasando
6. Probar visualmente en `http://localhost:3000`
7. Commit con prefijo convencional
8. PR hacia `develop` con `Closes #N`
9. Esperar CI (`Type check, tests y build`) — gate obligatorio
10. Merge con squash → staging → revisar → PR `develop → main` **con merge commit** → deploy por digest atestado, con un plan que aprueba Andrés en el host (`projects/tripplanner.md` de homelab-docs)

**Project board:** https://github.com/users/aacienfuegos/projects/1

---

## Importación vía IA

### Decisiones de diseño (compartidas web y android)

**JSON en vez de CSV**: un único fichero cubre las 6 secciones heterogéneas. CSV requeriría 6 ficheros distintos o un formato ad-hoc que los LLMs generan de forma más inconsistente.

**Prompt en inglés**: los LLMs actuales siguen esquemas JSON con más precisión cuando las instrucciones están en inglés. Las fechas del viaje se incluyen en el prompt para que la IA resuelva años ambiguos ("15 de junio" → año correcto).

**Fuzzy matching para duplicados**: normaliza los strings (quita diacríticos, puntuación, espacios extra) y aplica Levenshtein con umbral 85% sobre palabras ordenadas alfabéticamente. Esto cubre "Hotel Marriott" ↔ "Marriott Hotel". Si los dos nombres llevan números y no son los mismos, no son duplicados ("Act 01" ≠ "Act 02"). Los números de vuelo usan exact match (`IB1234 ≠ IB1235`).

**Future-proofing (web)**: en `import.ts`, los arrays de `createMany` están tipados como `Prisma.XCreateManyInput[]`. Si se añade un campo no-nullable al schema de Prisma sin actualizar el wizard, `tsc --noEmit` falla antes de que el código llegue a producción.

### Archivos clave (web)

| Archivo | Propósito |
|---|---|
| `packages/shared/import-schemas.ts` | Zod schemas para las 6 secciones. **Fuente de verdad** |
| `packages/shared/import-prompt.ts` | Genera el prompt del modo manual con `generateImportPrompt()` |
| `apps/web/src/actions/import.ts` | `bulkImport` + `checkDuplicates` con Prisma |
| `apps/web/src/components/import/ReviewStep.tsx` | Paso 3: tabs por sección, checkboxes, badge "Duplicado" |

### Archivos clave (android)

| Archivo | Propósito |
|---|---|
| `packages/shared/import-schemas.ts` | Mismo — compartido con la web |
| `apps/android/src/db/import.ts` | `bulkImport` + `checkDuplicates` con SQLite (port del web) |
| `apps/android/src/components/import/PromptStep.tsx` | Copia prompt al portapapeles via expo-clipboard |
| `apps/android/src/components/import/PasteStep.tsx` | Pegar JSON + validar |
| `apps/android/src/components/import/ReviewStep.tsx` | Preview + checkboxes + import |
