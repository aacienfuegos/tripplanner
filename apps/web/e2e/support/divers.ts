import type { BrowserContext } from "@playwright/test";
import { Client } from "pg";
import { encode } from "next-auth/jwt";
import { requireEnv } from "./env";
import { APP_ORIGIN, OAUTH_AUTH_URL } from "./network";

// Usuarios propios de las pruebas del logbook: los del seed tienen inmersiones que otras pruebas
// cuentan, y el límite de subidas es por usuario.
export type Diver = { readonly id: string; readonly name: string; readonly email: string };

export const diver = (name: string): Diver => ({
  id: `e2e-buceador-${name}`,
  name: `E2E Buceador ${name}`,
  email: `e2e-buceador-${name}@example.test`,
});

export async function withDb<T>(work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: requireEnv("DATABASE_URL") });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

// Aprobado y sin nada: borrarlo se lleva todo lo suyo.
export async function createDiver(user: Diver): Promise<void> {
  await withDb(async (client) => {
    await client.query('DELETE FROM "User" WHERE id = $1', [user.id]);
    await client.query(`INSERT INTO "User" (id, name, email, status) VALUES ($1, $2, $3, 'APPROVED')`, [
      user.id,
      user.name,
      user.email,
    ]);
  });
}

const COUNTS = {
  dives: '"DiveLog"',
  sites: '"DiveSite"',
  certifications: '"DiveCertification"',
  trips: '"Trip"',
  pending: '"DiveImportItem"',
} as const;

export async function countRows(user: Diver): Promise<Record<keyof typeof COUNTS | "samples", number>> {
  return withDb(async (client) => {
    const count = async (from: string) =>
      Number((await client.query(`SELECT count(*) AS n FROM ${from} WHERE "userId" = $1`, [user.id])).rows[0].n);
    return {
      dives: await count(COUNTS.dives),
      sites: await count(COUNTS.sites),
      certifications: await count(COUNTS.certifications),
      trips: await count(COUNTS.trips),
      pending: await count(COUNTS.pending),
      samples: await count('"DiveProfileSample" s JOIN "DiveLog" d ON d.id = s."diveLogId"'),
    };
  });
}

// Como usePendingSession y useOAuthServerSession (support/auth.ts), para cualquier usuario: la
// cookie de cada servidor va firmada con su nombre.
export async function addDiverSession(context: BrowserContext, user: Diver, server: "app" | "oauth"): Promise<void> {
  const name = server === "app" ? "authjs.session-token" : "__Secure-authjs.session-token";
  const value = await encode({
    token: { sub: user.id, name: user.name, email: user.email },
    secret: requireEnv("AUTH_SECRET"),
    salt: name,
  });
  const url = server === "app" ? APP_ORIGIN : OAUTH_AUTH_URL;
  await context.addCookies([{ name, value, url, httpOnly: true, sameSite: "Lax" }]);
}
