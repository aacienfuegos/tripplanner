import { timingSafeStringEqual } from "@/lib/timing-safe";

// prisma/seed.ts repite estas constantes y la condición del usuario de pruebas
// (no puede importar de src/): si cambian aquí, cambian allí.
export const DEV_USER_ID = "dev-local-user-001";
export const DEV_TESTER_ID = "dev-tester-001";
export const DEV_TESTER_EMAIL = "tester@dev.local";
export const DEV_TESTER_NAME = "Usuario de pruebas";
// El proveedor dev-credentials no tiene límite de intentos.
export const DEV_TESTER_MIN_PASSWORD = 16;

type Env = Readonly<Record<string, string | undefined>>;

export interface DevUser {
  readonly id: string;
  readonly email: string;
  readonly name: string;
}

// Staging comparte la misma imagen Docker que producción (next start fuerza
// NODE_ENV=production en ambas) — ALLOW_DEV_LOGIN es el único flag que las
// distingue, y solo debe existir en el .env de staging, nunca en el de prod.
export function devLoginAllowed(env: Env = process.env): boolean {
  return env.NODE_ENV !== "production" || env.ALLOW_DEV_LOGIN === "true";
}

function adminCredentials(env: Env): { readonly email: string; readonly password: string } | null {
  const email = env.DEV_ADMIN_EMAIL;
  const password = env.DEV_ADMIN_PASSWORD;
  return email && password ? { email, password } : null;
}

function testerPassword(env: Env): string | null {
  const password = env.DEV_TESTER_PASSWORD;
  return password !== undefined && password.length >= DEV_TESTER_MIN_PASSWORD ? password : null;
}

export function devLoginEnabled(env: Env = process.env): boolean {
  return devLoginAllowed(env) && (adminCredentials(env) !== null || testerPassword(env) !== null);
}

export function matchDevCredentials(
  email: string | undefined,
  password: string | undefined,
  env: Env = process.env,
): DevUser | null {
  if (!devLoginAllowed(env) || email === undefined || password === undefined) return null;

  const admin = adminCredentials(env);
  if (
    admin &&
    timingSafeStringEqual(email.trim(), admin.email.trim()) &&
    timingSafeStringEqual(password, admin.password)
  ) {
    return { id: DEV_USER_ID, email: admin.email, name: "Dev Admin" };
  }

  const tester = testerPassword(env);
  if (
    tester !== null &&
    timingSafeStringEqual(email.trim(), DEV_TESTER_EMAIL) &&
    timingSafeStringEqual(password, tester)
  ) {
    return { id: DEV_TESTER_ID, email: DEV_TESTER_EMAIL, name: DEV_TESTER_NAME };
  }

  return null;
}
