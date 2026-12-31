import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEV_TESTER_EMAIL,
  DEV_TESTER_ID,
  DEV_TESTER_MIN_PASSWORD,
  DEV_USER_ID,
  devLoginAllowed,
  devLoginEnabled,
  matchDevCredentials,
} from "@/lib/dev-login";

/**
 * Tests for the authorized() callback logic in auth.config.ts.
 * We test the behavior directly without importing Next.js internals.
 */

// Replicated logic from authConfig.callbacks.authorized
function authorized(isLoggedIn: boolean, pathname: string): boolean | "redirect" {
  const isAuthPage = pathname.startsWith("/auth");
  if (isAuthPage) return true;
  if (isLoggedIn) return true;
  return "redirect";
}

describe("auth authorized callback", () => {
  it("allows unauthenticated access to /auth/signin", () => {
    expect(authorized(false, "/auth/signin")).toBe(true);
  });

  it("allows unauthenticated access to /auth/error", () => {
    expect(authorized(false, "/auth/error")).toBe(true);
  });

  it("allows authenticated access to /dashboard", () => {
    expect(authorized(true, "/dashboard")).toBe(true);
  });

  it("allows authenticated access to /trips", () => {
    expect(authorized(true, "/trips")).toBe(true);
  });

  it("redirects unauthenticated user from /dashboard", () => {
    expect(authorized(false, "/dashboard")).toBe("redirect");
  });

  it("redirects unauthenticated user from /trips/abc", () => {
    expect(authorized(false, "/trips/abc")).toBe("redirect");
  });

  it("allows authenticated user to access auth pages (already logged in)", () => {
    // Auth pages always return true regardless of login state
    expect(authorized(true, "/auth/signin")).toBe(true);
  });
});

// ─── Dev Login: credenciales y permiso ───────────────────────────────────────
// Prueban las funciones reales de src/lib/dev-login.ts, que usan auth.ts y la
// página de login. Comparan con timingSafeStringEqual (issue #191).

const DEV_EMAIL = "admin@dev.local";
const DEV_PASSWORD = "admin123";
const TESTER_PASSWORD = "contrasena-de-pruebas-larga";

const ADMIN_ENV = { NODE_ENV: "development", DEV_ADMIN_EMAIL: DEV_EMAIL, DEV_ADMIN_PASSWORD: DEV_PASSWORD } as const;
const BOTH_ENV = { ...ADMIN_ENV, DEV_TESTER_PASSWORD: TESTER_PASSWORD } as const;
const TESTER_ONLY_ENV = { NODE_ENV: "development", DEV_TESTER_PASSWORD: TESTER_PASSWORD } as const;

describe("dev credentials authorize", () => {
  it("returns dev user for correct credentials", () => {
    const user = matchDevCredentials(DEV_EMAIL, DEV_PASSWORD, ADMIN_ENV);
    expect(user).toEqual({ id: DEV_USER_ID, email: DEV_EMAIL, name: "Dev Admin" });
    expect(DEV_USER_ID).toBe("dev-local-user-001");
  });

  it("returns null for wrong password", () => {
    expect(matchDevCredentials(DEV_EMAIL, "wrongpassword", ADMIN_ENV)).toBeNull();
  });

  it("returns null for wrong email", () => {
    expect(matchDevCredentials("other@dev.local", DEV_PASSWORD, ADMIN_ENV)).toBeNull();
  });

  it("returns null for undefined credentials", () => {
    expect(matchDevCredentials(undefined, undefined, BOTH_ENV)).toBeNull();
  });

  it("trims whitespace from email before comparing", () => {
    expect(matchDevCredentials("  admin@dev.local  ", DEV_PASSWORD, ADMIN_ENV)).not.toBeNull();
  });

  it("returns null for a password of different length than the real one, without throwing", () => {
    expect(() => matchDevCredentials(DEV_EMAIL, "x", ADMIN_ENV)).not.toThrow();
    expect(matchDevCredentials(DEV_EMAIL, "x", ADMIN_ENV)).toBeNull();
    expect(matchDevCredentials(DEV_EMAIL, "a-much-longer-password-than-the-real-one", ADMIN_ENV)).toBeNull();
  });

  it("returns null for any credentials in production without ALLOW_DEV_LOGIN", () => {
    const env = { ...BOTH_ENV, NODE_ENV: "production" };
    expect(matchDevCredentials(DEV_EMAIL, DEV_PASSWORD, env)).toBeNull();
    expect(matchDevCredentials(DEV_TESTER_EMAIL, TESTER_PASSWORD, env)).toBeNull();
  });
});

describe("dev credentials authorize — usuario de pruebas (CA3, CA6)", () => {
  it("entra con su contraseña, como dev-tester-001 y sin isAdmin en lo que devuelve", () => {
    const user = matchDevCredentials(DEV_TESTER_EMAIL, TESTER_PASSWORD, BOTH_ENV);
    expect(user).toEqual({ id: "dev-tester-001", email: "tester@dev.local", name: "Usuario de pruebas" });
    expect(user?.id).toBe(DEV_TESTER_ID);
    expect(user).not.toHaveProperty("isAdmin");
  });

  it("recorta los espacios del correo", () => {
    expect(matchDevCredentials("  tester@dev.local ", TESTER_PASSWORD, BOTH_ENV)?.id).toBe(DEV_TESTER_ID);
  });

  it("con una contraseña distinta no entra", () => {
    expect(matchDevCredentials(DEV_TESTER_EMAIL, "otra-contrasena-de-pruebas", BOTH_ENV)).toBeNull();
    expect(matchDevCredentials(DEV_TESTER_EMAIL, "", BOTH_ENV)).toBeNull();
  });

  it.each([
    ["sin definir", undefined],
    ["vacía", ""],
    ["un espacio", " "],
    ["de 15 caracteres", "a".repeat(15)],
  ])("con DEV_TESTER_PASSWORD %s no entra con ninguna contraseña", (_label, value) => {
    const env = { ...ADMIN_ENV, DEV_TESTER_PASSWORD: value };
    for (const candidate of ["", " ", "a".repeat(15), "a".repeat(16), TESTER_PASSWORD, DEV_PASSWORD]) {
      expect(matchDevCredentials(DEV_TESTER_EMAIL, candidate, env)).toBeNull();
    }
    expect(devLoginEnabled({ NODE_ENV: "development", DEV_TESTER_PASSWORD: value })).toBe(false);
  });

  it("con DEV_TESTER_PASSWORD de 16 caracteres entra", () => {
    const password = "b".repeat(DEV_TESTER_MIN_PASSWORD);
    expect(DEV_TESTER_MIN_PASSWORD).toBe(16);
    const env = { NODE_ENV: "development", DEV_TESTER_PASSWORD: password };
    expect(matchDevCredentials(DEV_TESTER_EMAIL, password, env)?.id).toBe(DEV_TESTER_ID);
    expect(devLoginEnabled(env)).toBe(true);
  });

  it("funciona sin las variables del admin", () => {
    expect(devLoginEnabled(TESTER_ONLY_ENV)).toBe(true);
    expect(matchDevCredentials(DEV_TESTER_EMAIL, TESTER_PASSWORD, TESTER_ONLY_ENV)?.id).toBe(DEV_TESTER_ID);
    expect(matchDevCredentials(DEV_EMAIL, TESTER_PASSWORD, TESTER_ONLY_ENV)).toBeNull();
  });

  it("su contraseña no vale con el correo del admin ni la del admin con el suyo", () => {
    expect(matchDevCredentials(DEV_EMAIL, TESTER_PASSWORD, BOTH_ENV)).toBeNull();
    expect(matchDevCredentials(DEV_TESTER_EMAIL, DEV_PASSWORD, BOTH_ENV)).toBeNull();
  });

  it("el admin sigue entrando como antes con el usuario de pruebas definido", () => {
    expect(matchDevCredentials(DEV_EMAIL, DEV_PASSWORD, BOTH_ENV)?.id).toBe(DEV_USER_ID);
  });
});

// ─── Dev Login staging gate ───────────────────────────────────────────────────
// Staging and production share the same Docker image (next start forces
// NODE_ENV=production in both) — ALLOW_DEV_LOGIN is the only thing that tells
// them apart, and must never be satisfiable by NODE_ENV alone outside dev.

describe("dev login staging gate", () => {
  it("is allowed in development regardless of the flag", () => {
    expect(devLoginAllowed({ NODE_ENV: "development" })).toBe(true);
  });

  it("is blocked in production without the explicit flag", () => {
    expect(devLoginAllowed({ NODE_ENV: "production" })).toBe(false);
  });

  it('is allowed in production only with the flag explicitly set to "true"', () => {
    expect(devLoginAllowed({ NODE_ENV: "production", ALLOW_DEV_LOGIN: "true" })).toBe(true);
  });

  it("is blocked in production for any other flag value (typo-safe)", () => {
    expect(devLoginAllowed({ NODE_ENV: "production", ALLOW_DEV_LOGIN: "1" })).toBe(false);
    expect(devLoginAllowed({ NODE_ENV: "production", ALLOW_DEV_LOGIN: "yes" })).toBe(false);
  });

  it("devLoginEnabled: en producción sin ALLOW_DEV_LOGIN, false aunque DEV_TESTER_PASSWORD esté (CA4)", () => {
    expect(devLoginEnabled({ ...TESTER_ONLY_ENV, NODE_ENV: "production" })).toBe(false);
    expect(devLoginEnabled({ ...BOTH_ENV, NODE_ENV: "production" })).toBe(false);
    expect(devLoginEnabled({ ...TESTER_ONLY_ENV, NODE_ENV: "production", ALLOW_DEV_LOGIN: "true" })).toBe(true);
  });

  it("devLoginEnabled: sin credenciales de ningún usuario, false", () => {
    expect(devLoginEnabled({ NODE_ENV: "development" })).toBe(false);
    expect(devLoginEnabled({ NODE_ENV: "development", DEV_ADMIN_EMAIL: DEV_EMAIL })).toBe(false);
    expect(devLoginEnabled(ADMIN_ENV)).toBe(true);
  });
});

// ─── OAuth account linking (issue #176) ──────────────────────────────────────
// allowDangerousEmailAccountLinking must stay off: it auto-links a new OAuth
// sign-in to an existing account purely by matching email, with no confirmation
// from an already-authenticated session. Guard against it creeping back in.

describe("OAuth provider config — account linking", () => {
  const authConfigSource = readFileSync(
    join(__dirname, "../lib/auth.config.ts"),
    "utf-8",
  );

  it("does not enable allowDangerousEmailAccountLinking anywhere", () => {
    expect(authConfigSource).not.toMatch(/allowDangerousEmailAccountLinking/);
  });
});
