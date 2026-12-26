import type { Page } from "@playwright/test";
import { es } from "@/i18n";
import { test, expect, blockExternalRequests } from "./support/fixtures";
import { loginDevAdmin, loginTester, submitDevLogin } from "./support/auth";
import { requireEnv } from "./support/env";
import { attachScreenshot } from "./support/layout";
import { APP_ORIGIN } from "./support/network";
import { TESTER } from "./support/users";

// El usuario de pruebas lo crea el seed de la CI (DEV_TESTER_PASSWORD en el
// smoke test de ci.yml): aprobado, con nombre y sin isAdmin.

async function openUserMenu(page: Page) {
  await page
    .locator('header [data-slot="dropdown-menu-trigger"]')
    .filter({ has: page.locator('[data-slot="avatar"]') })
    .click();
  await expect(page.locator('a[href="/profile"]')).toBeVisible();
}

test("CA3: con una contraseña errónea, el usuario de pruebas no entra", async ({ page }, testInfo) => {
  await submitDevLogin(page, TESTER.email, "contrasena-erronea-de-pruebas");
  // devSignIn convierte cualquier AuthError en /auth/error?error=CredentialsSignin.
  await expect(page).toHaveURL(/\/auth\/error\?error=CredentialsSignin$/);
  await attachScreenshot(page, testInfo, "usuario-pruebas-contrasena-erronea");

  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/auth\/signin$/);
});

test("CA1: con su contraseña llega a /dashboard sin pasar por /auth/pending ni /onboarding", async ({ page }, testInfo) => {
  const visited: string[] = [];
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) visited.push(new URL(frame.url()).pathname);
  });

  await loginTester(page);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(es.dashboardTitle);
  expect(visited.filter((path) => path === "/auth/pending" || path === "/onboarding")).toEqual([]);
  await attachScreenshot(page, testInfo, "usuario-pruebas-dashboard");
});

test("CA2: no ve el enlace de administración y /admin lo manda a /dashboard", async ({ page }, testInfo) => {
  await loginTester(page);

  await openUserMenu(page);
  await expect(page.locator('a[href="/admin"]')).toHaveCount(0);
  await attachScreenshot(page, testInfo, "usuario-pruebas-menu-sin-admin");
  await page.keyboard.press("Escape");

  await page.goto("/admin");
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole("heading", { name: es.navAdmin })).toHaveCount(0);
  await attachScreenshot(page, testInfo, "usuario-pruebas-admin-redirige");
});

test("CA8: revocar y denegar desde /admin cortan su sesión y su login, y se vuelve a aprobar", async ({ page, context, browser }, testInfo) => {
  await loginTester(page);

  const adminContext = await browser.newContext({ baseURL: APP_ORIGIN, locale: "es-ES" });
  const expectNoUnexpectedRequests = await blockExternalRequests(adminContext);
  try {
    const admin = await adminContext.newPage();
    await loginDevAdmin(admin);
    await admin.goto("/admin");
    await expect(admin.getByRole("heading", { level: 1, name: es.navAdmin })).toBeVisible();

    const section = (title: string) =>
      admin.locator('[data-slot="card"]').filter({ has: admin.getByText(title, { exact: true }) });
    const pending = section(es.pendingRequestsTitle);
    const approved = section(es.approvedUsersTitle);
    const denied = section(es.deniedUsersTitle);
    // La fila es el div más interno que tiene el correo y el botón.
    const row = (card: ReturnType<typeof section>, button: string) =>
      card
        .locator("div")
        .filter({ hasText: TESTER.email })
        .filter({ has: admin.getByRole("button", { name: button }) })
        .last();

    // Revocar: pasa a PENDING y la sesión abierta acaba en /auth/pending.
    await row(approved, es.revokeBtn).getByRole("button", { name: es.revokeBtn }).click();
    await expect(pending.getByText(TESTER.email, { exact: true })).toBeVisible();
    await page.reload();
    await expect(page).toHaveURL(/\/auth\/pending$/);
    await attachScreenshot(page, testInfo, "usuario-pruebas-revocado");

    // Denegar: pasa a DENIED y la sesión abierta acaba en AccessDenied.
    await row(pending, es.denyBtn).getByRole("button", { name: es.denyBtn }).click();
    await expect(denied.getByText(TESTER.email, { exact: true })).toBeVisible();
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/auth\/error\?error=AccessDenied$/);
    await attachScreenshot(page, testInfo, "usuario-pruebas-denegado-sesion");

    // Un login nuevo con la contraseña buena no llega a /dashboard.
    await context.clearCookies();
    await submitDevLogin(page, TESTER.email, requireEnv("DEV_TESTER_PASSWORD"));
    await expect(page).toHaveURL(/\/auth\/error\?error=/);
    await attachScreenshot(page, testInfo, "usuario-pruebas-denegado-login");
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/auth\/signin$/);

    await admin.reload();
    await expect(denied.getByText(TESTER.email, { exact: true })).toBeVisible();
    await attachScreenshot(admin, testInfo, "admin-usuario-pruebas-denegado");

    // Se vuelve a aprobar para no dejar sucia la base de las e2e.
    await row(denied, es.restoreBtn).getByRole("button", { name: es.restoreBtn }).click();
    await expect(approved.getByText(TESTER.email, { exact: true })).toBeVisible();
    await loginTester(page);
  } finally {
    await adminContext.close();
  }
  expectNoUnexpectedRequests();
});
