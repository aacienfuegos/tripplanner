import { readFileSync } from "node:fs";
import type { APIRequestContext, Page } from "@playwright/test";
import { en, es, type WebLocale } from "@/i18n";
import { writeLogbook, type Logbook } from "../src/__tests__/helpers/logbook-file";
import { countRows, createDiver, diver, addDiverSession, withDb, type Diver } from "./support/divers";
import { test, expect } from "./support/fixtures";
import { attachScreenshot, expectNoHorizontalOverflow } from "./support/layout";
import { OAUTH_ORIGIN } from "./support/network";

// Un programa mínimo de prueba: pide un código, espera la autorización y sube el fichero.
const CLIENT = "tripplanner-divelog-sync";
const none = { dives: 0, sites: 0, certifications: 0, trips: 0 };

test.skip(process.env.E2E_EXTERNAL_SERVER === "true", "la imagen se prueba con un AUTH_URL http, sin servidor OAuth");
test.use({ viewport: { width: 390, height: 844 } });

const textsOf = (locale: WebLocale) => (locale === "es" ? es : en);

async function open(page: Page, user: Diver, path: string, locale: WebLocale = "es") {
  await addDiverSession(page.context(), user, "oauth");
  await page.context().addCookies([{ name: "locale", value: locale, url: OAUTH_ORIGIN }]);
  await page.goto(`${OAUTH_ORIGIN}${path}`);
  await expect(page.locator("html")).toHaveAttribute("lang", locale);
}

async function askForCode(request: APIRequestContext): Promise<{ device_code: string; user_code: string }> {
  const response = await request.post(`${OAUTH_ORIGIN}/api/oauth/device`, {
    form: { client_id: CLIENT, scope: "dives:import offline_access" },
  });
  expect(response.status()).toBe(200);
  return response.json();
}

async function askForToken(request: APIRequestContext, deviceCode: string) {
  const response = await request.post(`${OAUTH_ORIGIN}/api/oauth/token`, {
    form: { grant_type: "urn:ietf:params:oauth:grant-type:device_code", client_id: CLIENT, device_code: deviceCode },
  });
  return { status: response.status(), body: await response.json() };
}

// Autoriza en la pantalla y devuelve el token del programa.
async function connect(page: Page, request: APIRequestContext, user: Diver): Promise<string> {
  const code = await askForCode(request);
  await open(page, user, "/oauth/device");
  await page.locator("#user-code").fill(code.user_code);
  await page.getByRole("button", { name: es.deviceContinue }).click();
  await page.getByRole("button", { name: es.agentsConsentAuthorize }).click();
  await expect(page.getByRole("heading", { name: es.deviceApprovedTitle })).toBeVisible();
  const { status, body } = await askForToken(request, code.device_code);
  expect(status).toBe(200);
  return body.access_token;
}

const upload = async (request: APIRequestContext, token: string, file: string) => {
  const response = await request.post(`${OAUTH_ORIGIN}/api/dives/sync`, {
    headers: { authorization: `Bearer ${token}`, "content-type": "application/octet-stream" },
    data: readFileSync(file),
    timeout: 90_000,
  });
  return { status: response.status(), body: await response.json() };
};

for (const locale of ["es", "en"] as const) {
  test(`conectar un programa con su código a 390 px (${locale})`, async ({ page, request }, testInfo) => {
    const t = textsOf(locale);
    const user = diver(`conexion-${locale}`);
    await createDiver(user);
    const code = await askForCode(request);
    await open(page, user, "/oauth/device", locale);
    await attachScreenshot(page, testInfo, `390px-codigo-${locale}`);
    await expectNoHorizontalOverflow(page, `código ${locale}`);

    await page.locator("#user-code").fill("BCDF-GHJK");
    await page.getByRole("button", { name: t.deviceContinue }).click();
    await expect(page.getByText(t.deviceErrorCode)).toBeVisible();
    await attachScreenshot(page, testInfo, `390px-codigo-no-valido-${locale}`);

    // Como lo escribiría alguien: en minúsculas y sin guion.
    await page.locator("#user-code").fill(code.user_code.toLowerCase().replace("-", ""));
    await page.getByRole("button", { name: t.deviceContinue }).click();
    await expect(page.getByText(t.deviceWarning)).toBeVisible();
    await expect(page.getByText(t.deviceConfirmIntro.replace("{code}", code.user_code))).toBeVisible();
    await attachScreenshot(page, testInfo, `390px-confirmar-${locale}`);
    await expectNoHorizontalOverflow(page, `confirmar ${locale}`);

    await page.locator("#device-name").fill("E2E Portátil");
    await page.getByRole("button", { name: t.agentsConsentAuthorize }).click();
    await expect(page.getByRole("heading", { name: t.deviceApprovedTitle })).toBeVisible();
    await attachScreenshot(page, testInfo, `390px-conectado-${locale}`);
    expect((await askForToken(request, code.device_code)).body.scope).toBe("dives:import offline_access");
    expect((await askForToken(request, code.device_code)).body.error).toBe("invalid_grant");

    await page.getByRole("link", { name: t.agentsGoToConnections }).click();
    await expect(page.getByText("E2E Portátil", { exact: true })).toBeVisible();
    await expect(page.getByText(t.agentsScopeDivesImport)).toBeVisible();
    await attachScreenshot(page, testInfo, `390px-conexiones-${locale}`);
    await expectNoHorizontalOverflow(page, `conexiones ${locale}`);
  });
}

test("sin sesión, la pantalla del código vuelve tras iniciar sesión", async ({ page }) => {
  // Redirige al AUTH_URL https, donde no escucha nadie: basta con ver adónde.
  const response = await page.request.get(`${OAUTH_ORIGIN}/oauth/device`, { maxRedirects: 0 });
  const location = new URL(response.headers().location, OAUTH_ORIGIN);
  expect(location.pathname).toBe("/auth/signin");
  expect(location.searchParams.get("callbackUrl")).toBe("/oauth/device");
});

test("subir el mismo logbook dos veces a la vez, y otra después, no duplica nada (CA5)", async ({ page, request }, testInfo) => {
  const user = diver("repetido");
  await createDiver(user);
  const token = await connect(page, request, user);
  const file = writeLogbook(testInfo.outputDir, {
    sites: [{ id: "s1", name: "E2E Cala" }],
    certifications: [{ id: "c1", agency: "PADI", level: "Rescue Diver" }],
    dives: Array.from({ length: 40 }, (_, i) => ({
      id: `d${i}`,
      at: `2025-0${1 + Math.floor(i / 20)}-${String((i % 20) + 1).padStart(2, "0")} 10:00`,
      site: "s1",
      samples: 100,
    })),
  });
  const both = await Promise.all([upload(request, token, file), upload(request, token, file)]);
  expect(both.filter(({ status }) => status === 200 || status === 429)).toHaveLength(2);
  const imported = both.filter(({ status, body }) => status === 200 && body.imported.dives === 40);
  expect(imported).toHaveLength(1);
  const expected = { dives: 40, sites: 1, certifications: 1, trips: 0, pending: 0, samples: 4000 };
  expect(await countRows(user)).toEqual(expected);

  const again = await upload(request, token, file);
  expect(again).toMatchObject({ status: 200, body: { imported: none, existing: { dives: 40 } } });
  expect(await countRows(user)).toEqual(expected);
});

// Con todo lo que puede quedar pendiente.
const PENDING: Logbook = {
  sites: [{ id: "s1", name: "E2E Cala del Moro" }],
  certifications: [{ id: "c1", agency: "PADI", level: "Rescue Diver" }],
  trips: [
    { id: "t1", name: "E2E Semana en el Mar Rojo", start: "2025-06-01", end: "2025-06-08" },
    { id: "t2", name: "E2E Puente de otoño", start: "2025-10-10", end: "2025-10-12" },
  ],
  dives: [
    { id: "d1", at: "2025-06-02 10:00", site: "s1", trip: "t1" },
    { id: "d2", at: "2025-06-03 10:00", site: "s1", samples: 50 },
    { id: "d3", at: "2025-10-11 10:00", trip: "t2" },
  ],
};

// Lo que el usuario ya había apuntado a mano.
async function typeByHand(user: Diver) {
  await withDb(async (client) => {
    await client.query(`INSERT INTO "DiveSite" (id, "userId", name, "updatedAt") VALUES ($1, $2, 'E2E Cala del Moro', now())`, [
      `${user.id}-sitio`,
      user.id,
    ]);
    // La hora, como la guarda el servidor: en la zona de su proceso, que en la CI es UTC.
    await client.query(
      `INSERT INTO "DiveLog" (id, "userId", date, "diveNumber", "depthMax", "bottomTime", "gasMix", "updatedAt")
       VALUES ($1, $2, $3, 1, 20, 40, 'AIR', now())`,
      [`${user.id}-inmersion`, user.id, new Date("2025-06-03T10:00:00").toISOString()],
    );
    await client.query(
      `INSERT INTO "DiveCertification" (id, "userId", agency, level, "updatedAt") VALUES ($1, $2, 'PADI', 'Rescue Diver', now())`,
      [`${user.id}-certificacion`, user.id],
    );
    for (const [n, start, end] of [
      [1, "2025-05-30", "2025-06-04"],
      [2, "2025-06-05", "2025-06-10"],
    ] as const) {
      await client.query(
        `INSERT INTO "Trip" (id, "userId", name, "startDate", "endDate", "updatedAt") VALUES ($1, $2, $3, $4, $5, now())`,
        [`${user.id}-viaje-${n}`, user.id, `E2E Viaje ${n}`, start, end],
      );
    }
  });
}

for (const locale of ["es", "en"] as const) {
  test(`resolver lo pendiente a 390 px (${locale})`, async ({ page, request }, testInfo) => {
    const t = textsOf(locale);
    const user = diver(`pendiente-${locale}`);
    await createDiver(user);
    await typeByHand(user);
    const token = await connect(page, request, user);
    const file = writeLogbook(testInfo.outputDir, PENDING);
    const { status, body } = await upload(request, token, file);
    expect(status).toBe(200);
    expect(body).toMatchObject({ imported: { ...none, dives: 2 }, pending: { dives: 1, sites: 1, certifications: 1, trips: 2 } });

    await open(page, user, "/dives", locale);
    const block = page.getByRole("region", { name: t.diveImportsTitle });
    const card = (text: string) => block.locator('[data-slot="card"]').filter({ hasText: text });
    await expect(block.locator('[data-slot="card"]')).toHaveCount(5);
    await attachScreenshot(page, testInfo, `390px-pendiente-${locale}`);
    await expectNoHorizontalOverflow(page, `pendiente ${locale}`);

    await card("E2E Cala del Moro").getByRole("button", { name: t.diveImportsSameMasculine }).click();
    await expect(card("E2E Cala del Moro")).toHaveCount(0);
    const repeated = card(t.diveImportsDive.replace("{depth}", "20"));
    await repeated.getByRole("button", { name: t.diveImportsOther }).click();
    await expect(repeated).toHaveCount(0);

    // Con dos viajes posibles hay que elegir antes.
    const trip = card("E2E Semana en el Mar Rojo");
    await expect(trip.getByRole("button", { name: t.diveImportsTripUse })).toBeDisabled();
    await trip.getByRole("combobox").click();
    await page.getByRole("option", { name: /^E2E Viaje 1/ }).click();
    await trip.getByRole("button", { name: t.diveImportsTripUse }).click();
    await expect(trip).toHaveCount(0);

    await block.getByRole("button", { name: t.diveImportsAcceptAll }).click();
    const dialog = page.getByRole("dialog");
    await attachScreenshot(page, testInfo, `390px-aceptar-todo-${locale}`);
    await dialog.getByRole("button", { name: t.diveImportsAcceptAll }).click();
    await expect(block).toHaveCount(0);

    // 3 inmersiones del fichero y la escrita a mano; el sitio y la certificación, los del usuario; los
    // dos viajes suyos y el creado.
    const expected = { dives: 4, sites: 1, certifications: 1, trips: 3, pending: 0, samples: 50 };
    expect(await countRows(user)).toEqual(expected);
    const again = await upload(request, token, file);
    expect(again.body).toMatchObject({ imported: none, pending: none, existing: { dives: 3, sites: 1, certifications: 1, trips: 2 } });
    expect(await countRows(user)).toEqual(expected);

    await open(page, user, "/profile/agents?tab=audit", locale);
    await expect(page.getByText(t.agentsEntityDiveSync)).toBeVisible();
    await expect(page.getByText(t.diveSyncImported.replace("{counts}", t.diveSyncCounts.dives(2)))).toBeVisible();
    await attachScreenshot(page, testInfo, `390px-registro-${locale}`);
    await expectNoHorizontalOverflow(page, `registro ${locale}`);
  });
}

test("dos Aceptar a la vez del mismo viaje crean uno (CA16)", async ({ page, request }, testInfo) => {
  const user = diver("carrera");
  await createDiver(user);
  const token = await connect(page, request, user);
  const file = writeLogbook(testInfo.outputDir, {
    trips: [{ id: "t1", name: "E2E Viaje nuevo", start: "2025-06-01", end: "2025-06-08" }],
    dives: [{ id: "d1", at: "2025-06-02 10:00", trip: "t1" }],
  });
  expect((await upload(request, token, file)).body.pending.trips).toBe(1);
  const other = await page.context().newPage();
  await open(page, user, "/dives");
  await open(other, user, "/dives");
  const accept = (tab: Page) => tab.getByRole("button", { name: es.diveImportsTripCreate }).click();
  await Promise.all([accept(page), accept(other)]);
  await expect(page.getByText(es.diveImportsDone).or(page.getByText(es.agentsNotFound))).toBeVisible();
  await expect(other.getByText(es.diveImportsDone).or(other.getByText(es.agentsNotFound))).toBeVisible();
  expect(await countRows(user)).toMatchObject({ trips: 1, pending: 0, dives: 1 });
});

test("lo borrado en TripPlanner no vuelve al sincronizar (CA10)", async ({ page, request }, testInfo) => {
  const user = diver("borrado");
  await createDiver(user);
  const token = await connect(page, request, user);
  const file = writeLogbook(testInfo.outputDir, { dives: [{ id: "d1", at: "2025-06-02 10:00" }, { id: "d2", at: "2025-06-03 10:00" }] });
  expect((await upload(request, token, file)).body.imported.dives).toBe(2);
  const id = await withDb(async (client) => (await client.query('SELECT id FROM "DiveLog" WHERE "userId" = $1 AND "externalId" = $2', [user.id, "d1"])).rows[0].id);
  await open(page, user, `/dives/${id}`);
  // El botón es solo un icono, sin nombre.
  await page.locator("button:has(svg.lucide-trash-2)").click();
  await page.getByRole("dialog").getByRole("button", { name: es.delete }).click();
  await page.waitForURL("**/dives");
  const again = await upload(request, token, file);
  expect(again.body).toMatchObject({ imported: none, existing: { dives: 1 }, discarded: { dives: 1 } });
  expect((await countRows(user)).dives).toBe(1);
});

test("500 inmersiones con 1000 muestras cada una entran en menos de 60 segundos", async ({ page, request }, testInfo) => {
  test.setTimeout(150_000);
  const user = diver("grande");
  await createDiver(user);
  const token = await connect(page, request, user);
  const file = writeLogbook(testInfo.outputDir, {
    sites: [{ id: "s1", name: "E2E Cala" }],
    dives: Array.from({ length: 500 }, (_, i) => ({
      id: `d${i}`,
      at: `${2005 + Math.floor(i / 336)}-${String(1 + (Math.floor(i / 28) % 12)).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")} 10:00`,
      site: "s1",
      samples: 1000,
    })),
  });
  const start = performance.now();
  const { status, body } = await upload(request, token, file);
  const seconds = (performance.now() - start) / 1000;
  testInfo.annotations.push({ type: "duración", description: `${seconds.toFixed(1)} s` });
  console.log(`500 x 1000 muestras: ${seconds.toFixed(1)} s`);
  expect(status).toBe(200);
  expect(body.imported.dives).toBe(500);
  expect(seconds).toBeLessThan(60);
  expect((await countRows(user)).samples).toBe(500_000);
});
