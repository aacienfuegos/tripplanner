---
name: expo-sqlite
description: Expo SQLite (apps/android) — inicialización, migraciones con PRAGMA user_version, queries y patrones del proyecto
metadata:
  type: skill
---

# Expo SQLite (`apps/android`)

La versión sale del SDK de Expo: `apps/android/package.json`.

## Inicialización

Solo en `app/_layout.tsx` al arrancar la app. Una sola vez. Es síncrona.

```ts
import { initDatabase } from "@/db/database"; // "@/" apunta a src/
// En el root layout, antes de renderizar las pantallas
initDatabase();
```

## Migraciones con PRAGMA user_version

Sistema de migraciones versionadas sin ORM:

```ts
// src/db/database.ts, dentro de migrate(database), después de la última
if (user_version < N) {
  database.execSync(`
    ALTER TABLE trips ADD COLUMN destination TEXT;
    PRAGMA user_version = N;
  `);
}
```

- Sube también `CURRENT_SCHEMA_VERSION` a `N`: la copia de seguridad lo usa para rechazar las de una
  versión posterior.
- Usa `database`, el parámetro, y no `db`: `migrate()` se aplica también a la base de una copia de
  seguridad antes de importarla (`src/backup/import.ts`).
- No edites una migración publicada: las instalaciones que ya la pasaron no la repiten.

**NUNCA** resetear `user_version` a un valor menor. Las migraciones son one-way.

## Convención de columnas

**snake_case** en SQLite y también en los tipos TypeScript de este proyecto:

```ts
// CORRECTO — consistente con SQLite
type Trip = {
  id: number;
  trip_id: number;       // FK
  start_date: string;
  flight_number: string;
}

// INCORRECTO — no usar camelCase en los tipos de DB
type Trip = {
  startDate: string;   // ← no
}
```

## Queries seguras (sin SQL injection)

Siempre usar placeholders `?`:

```ts
// CORRECTO
const trip = db.getFirstSync<Trip>(
  'SELECT * FROM trips WHERE id = ?',
  [tripId]
);

// INCORRECTO — vulnerable a SQL injection
const trip = db.execSync(`SELECT * FROM trips WHERE id = ${tripId}`);
```

## Operaciones bulk (para import wizard)

**Las columnas sensibles se cifran antes de insertar.** `bulkCreateFlights()` no cifra: espera los datos
ya pasados por `encryptImportFlights()` (reserva, enlace y notas). El cifrado es asíncrono y
`withTransactionSync` no admite `await`, así que va antes de la transacción:

```ts
// src/db/import.ts, bulkImport()
const encryptedFlights = await encryptImportFlights(data.flights);
db.withTransactionSync(() => {
  bulkCreateFlights(tripId, encryptedFlights);
});
```

Lo mismo vale para alojamientos, actividades y documentos. La lista completa de columnas cifradas está en
`src/crypto/encryptedColumns.ts`; una nueva se añade ahí, o la copia de seguridad no se podrá leer en
otro móvil. Modelo a seguir: `src/db/flights.ts`, con `encryptText()` y `decryptText()` de
`src/crypto/fieldEncryption.ts`.

## Web no soportada

`expo-sqlite` usa `Atomics.wait()` — bloqueado por W3C en navegadores. No hay stub para web: la app es
solo Android.

## Tablas

Las tablas y la versión actual del esquema están en `src/db/database.ts`. Para añadir una sección,
una migración nueva al final, como arriba.

<!-- Generado desde .claude/skills/expo-sqlite/SKILL.md. Editar allí. -->
