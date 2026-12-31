import type { BrowserContext, Page } from "@playwright/test";
import { encode } from "next-auth/jwt";
import { es } from "@/i18n";
import { requireEnv } from "./env";
import { APP_ORIGIN } from "./network";
import { TESTER } from "./users";

// Sobre http, Auth.js usa el nombre sin el prefijo __Secure-; es también la salt del JWE.
const SESSION_COOKIE = "authjs.session-token";

export async function submitDevLogin(page: Page, email: string, password: string) {
  await page.goto("/auth/signin");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(password);
  await page.getByRole("button", { name: es.enterBtn }).click();
}

export async function loginDevAdmin(page: Page) {
  await submitDevLogin(page, requireEnv("DEV_ADMIN_EMAIL"), requireEnv("DEV_ADMIN_PASSWORD"));
  await page.waitForURL("**/dashboard");
}

export async function loginTester(page: Page) {
  await submitDevLogin(page, TESTER.email, requireEnv("DEV_TESTER_PASSWORD"));
  await page.waitForURL("**/dashboard");
}

// Dev Login solo entra como el admin o el usuario de pruebas: la sesión de otro usuario se firma
// con el AUTH_SECRET del servidor de la prueba, y solo vale para ese servidor.
export async function usePendingSession(
  context: BrowserContext,
  user: { readonly id: string; readonly name: string; readonly email: string },
) {
  const value = await encode({
    token: { sub: user.id, name: user.name, email: user.email },
    secret: requireEnv("AUTH_SECRET"),
    salt: SESSION_COOKIE,
  });
  await context.addCookies([{ name: SESSION_COOKIE, value, url: APP_ORIGIN, httpOnly: true, sameSite: "Lax" }]);
}
