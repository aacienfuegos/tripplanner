import type { Page } from "@playwright/test";
import { Client } from "pg";
import { en, es, type WebLocale } from "@/i18n";
import { test, expect } from "./support/fixtures";
import { loginDevAdmin } from "./support/auth";
import { requireEnv } from "./support/env";
import { attachScreenshot, expectNoHorizontalOverflow } from "./support/layout";
import { APP_ORIGIN } from "./support/network";
import { DEV_ADMIN } from "./support/users";

// El viaje y las sugerencias se insertan en la base: crearlas por el servidor MCP necesita una
// conexión OAuth, y aquí se prueba lo que ve el usuario. Cada prueba tiene las suyas.
const HOTEL = "E2E Hotel de ejemplo con un nombre bastante largo";
const VISIT = "E2E Visita de ejemplo";
const UNDATED = "E2E Restaurante sin fecha";
const OUTSIDE = "E2E Actividad fuera del viaje";
const NOTES = '<img src=x onerror="alert(1)"> E2E notas';

const SUGGESTIONS = [
  { kind: "ACCOMMODATION", payload: { name: HOTEL, city: "Kioto", checkIn: "2027-05-12", checkOut: "2027-05-15", price: 300, notes: NOTES } },
  { kind: "ACTIVITY", payload: { name: VISIT, scheduledAt: "2027-05-13T10:00" } },
  { kind: "ACTIVITY", payload: { name: UNDATED } },
  { kind: "ACTIVITY", payload: { name: OUTSIDE, scheduledAt: "2027-06-20T18:00" } },
  // Datos que ya no pasan el esquema: cuenta en el aviso y no sale en la cronología.
  { kind: "ACTIVITY", payload: { city: "Kioto" } },
] as const;

async function withDb(work: (client: Client) => Promise<unknown>) {
  const client = new Client({ connectionString: requireEnv("DATABASE_URL") });
  await client.connect();
  try {
    await work(client);
  } finally {
    await client.end();
  }
}

let id = "";

test.beforeEach(async ({ page }) => {
  await loginDevAdmin(page);
  id = `e2e-sugerencias-${Date.now()}`;
  await withDb(async (client) => {
    await client.query(
      `INSERT INTO "OAuthClient" (id, "clientId", kind, name, "redirectUris", "ownerUserId")
       VALUES ($1, $1, 'MANUAL', 'E2E Agente', ARRAY['https://agente.example.test/callback'], $2)`,
      [id, DEV_ADMIN.id],
    );
    await client.query(
      `INSERT INTO "AgentGrant" (id, "userId", "clientId", name, "allTrips", scopes)
       VALUES ($1, $2, $1, 'E2E Agente', true, ARRAY['trips:suggest'])`,
      [id, DEV_ADMIN.id],
    );
    await client.query(
      `INSERT INTO "Trip" (id, "userId", name, "startDate", "endDate", "updatedAt")
       VALUES ($1, $2, 'E2E Viaje con sugerencias', '2027-05-10', '2027-05-16', now())`,
      [id, DEV_ADMIN.id],
    );
  });
});

test.afterEach(async () => {
  await withDb(async (client) => {
    await client.query(`DELETE FROM "Trip" WHERE id = $1`, [id]);
    await client.query(`DELETE FROM "OAuthClient" WHERE id = $1`, [id]);
  });
});

const suggest = () =>
  withDb(async (client) => {
    for (const [i, s] of SUGGESTIONS.entries()) {
      await client.query(
        `INSERT INTO "AgentSuggestion" (id, "tripId", "grantId", kind, payload) VALUES ($1, $2, $2, $3::"AgentSuggestionKind", $4)`,
        [`${id}-${i}`, id, s.kind, JSON.stringify(s.payload)],
      );
    }
  });

const row = (page: Page, name: string) => page.getByRole("button", { name });
const notice = (page: Page, locale: WebLocale = "es") =>
  page.getByRole("region", { name: (locale === "es" ? es : en).agentsSuggestionsTitle });

test("sugerencias en la página del viaje: aviso, cronología, aceptar y descartar", async ({ page }, testInfo) => {
  // Sin pendientes no hay aviso ni grupos (CA6).
  await page.goto(`/trips/${id}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
  await expect(page.getByText(es.undatedActivities, { exact: true })).toHaveCount(0);

  await suggest();
  await page.reload();
  await expect(notice(page)).toContainText(es.agentsSuggestionsPending(5));
  await expect(notice(page).getByRole("link", { name: es.unitAccommodation(1) })).toHaveAttribute("href", `/trips/${id}/accommodations`);
  await expect(notice(page).getByRole("link", { name: es.unitActivity(4) })).toHaveAttribute("href", `/trips/${id}/activities`);

  // El alojamiento, el día de entrada y el de salida, con las noches en las dos filas (CA3).
  await expect(row(page, HOTEL)).toHaveCount(2);
  await expect(row(page, HOTEL).nth(0)).toContainText(es.checkIn);
  await expect(row(page, HOTEL).nth(1)).toContainText(es.checkOut);
  for (const i of [0, 1]) await expect(row(page, HOTEL).nth(i)).toContainText(`12 may – 15 may, ${es.nightsLabel(3)}`);
  await expect(row(page, VISIT)).toContainText("10:00");
  await expect(row(page, UNDATED)).toBeVisible();
  await expect(page.getByText(es.agentsSuggestionsOutside, { exact: true })).toBeVisible();
  await expect(row(page, OUTSIDE)).toContainText("20 jun 2027");

  // Las pendientes no cuentan como actividades del viaje (CA7).
  const activityCount = page.locator("p").filter({ hasText: new RegExp(`^${es.statsActivities}$`) }).locator("xpath=following-sibling::p[1]");
  await expect(activityCount).toHaveText("0");
  await attachScreenshot(page, testInfo, "sugerencias-viaje");

  // La ficha, con las notas del agente como texto (CA5, CA8).
  await row(page, HOTEL).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(NOTES, { exact: true })).toBeVisible();
  await expect(dialog.getByText(es.agentsSuggestionBy.replace("{name}", "E2E Agente"))).toBeVisible();
  await attachScreenshot(page, testInfo, "sugerencias-ficha");
  await dialog.getByRole("button", { name: es.agentsSuggestionAccept }).click();
  await expect(dialog).toBeHidden();

  // Aceptada, es un alojamiento normal; descartada, desaparece. Sin recargar.
  await expect(row(page, HOTEL)).toHaveCount(0);
  await expect(page.getByRole("link", { name: HOTEL })).toHaveCount(2);
  await expect(notice(page)).toContainText(es.agentsSuggestionsPending(4));

  await row(page, VISIT).click();
  await dialog.getByRole("button", { name: es.agentsSuggestionDismiss }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(VISIT)).toHaveCount(0);
  await expect(notice(page)).toContainText(es.agentsSuggestionsPending(3));
  await attachScreenshot(page, testInfo, "sugerencias-resueltas");

  // La de datos no válidos se descarta desde su sección (CA4).
  await notice(page).getByRole("link", { name: es.unitActivity(3) }).click();
  await page.waitForURL(`**/trips/${id}/activities`);
  const unreadable = page.locator('[data-slot="card"]').filter({ hasText: es.agentsSuggestionUnreadable });
  await unreadable.getByRole("button", { name: es.agentsSuggestionDismiss }).click();
  await expect(unreadable).toHaveCount(0);
  await page.goto(`/trips/${id}`);
  await expect(notice(page)).toContainText(es.agentsSuggestionsPending(2));
});

test.describe("a 390 px", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  for (const locale of ["es", "en"] as const) {
    test(`sugerencias en la página del viaje (${locale}): sin desborde y con su etiqueta`, async ({ page }, testInfo) => {
      const t = locale === "es" ? es : en;
      await suggest();
      await page.context().addCookies([{ name: "locale", value: locale, url: APP_ORIGIN }]);
      await page.goto(`/trips/${id}`);
      await expect(notice(page, locale)).toContainText(t.agentsSuggestionsPending(5));
      for (const i of [0, 1]) {
        await expect(row(page, HOTEL).nth(i).getByText(t.agentsSuggestionTag, { exact: true })).toBeVisible();
        await expect(row(page, HOTEL).nth(i)).toContainText(t.nightsLabel(3));
      }
      await attachScreenshot(page, testInfo, `390px-sugerencias-${locale}`);
      await expectNoHorizontalOverflow(page, `sugerencias ${locale}`);

      await row(page, HOTEL).first().click();
      await expect(page.getByRole("dialog").getByRole("button", { name: t.agentsSuggestionAccept })).toBeVisible();
      await attachScreenshot(page, testInfo, `390px-sugerencias-ficha-${locale}`);
      await expectNoHorizontalOverflow(page, `ficha de sugerencia ${locale}`);
    });
  }
});
