import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { es } from "@/i18n";
import { buildHostileDivingLog } from "../src/__tests__/helpers/hostile-divinglog";
import { writeLogbook } from "../src/__tests__/helpers/logbook-file";
import { countRows, createDiver, diver, addDiverSession } from "./support/divers";
import { test, expect } from "./support/fixtures";
import { attachScreenshot } from "./support/layout";
import { APP_ORIGIN } from "./support/network";

// Va también contra la imagen: es lo que prueba que el lector de ficheros está dentro de ella.
const USER = diver("web");

test.beforeEach(async ({ context }) => {
  await createDiver(USER);
  await addDiverSession(context, USER, "app");
});

test("logbook: importar un fichero de Diving Log desde la web", async ({ page }, testInfo) => {
  const file = writeLogbook(testInfo.outputDir, {
    sites: [{ id: "e2e-s1", name: "E2E Cala", country: "Spain" }],
    certifications: [{ id: "e2e-c1", agency: "PADI", level: "Rescue Diver" }],
    dives: [
      { id: "e2e-d1", at: "2025-05-01 10:00", site: "e2e-s1", samples: 200 },
      { id: "e2e-d2", at: "2025-05-02 10:00", site: "e2e-s1" },
    ],
  });
  await page.goto("/dives");
  await page.getByRole("button", { name: es.diveImportTrigger }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator('input[type="file"]').setInputFiles(file);
  await expect(dialog.getByText(es.diveImportStepReview)).toBeVisible();
  await attachScreenshot(page, testInfo, "importar-revision");
  await dialog.getByRole("button", { name: es.importNItems(4) }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("link").filter({ hasText: "E2E Cala" })).toHaveCount(2);
  await expect.poll(() => countRows(USER)).toEqual({ dives: 2, sites: 1, certifications: 1, trips: 0, pending: 0, samples: 200 });
});

test("logbook: la web responde mientras lee un fichero hostil, y lo rechaza (CA17)", async ({ page, request }) => {
  const hostile = buildHostileDivingLog("tank");
  try {
    let done = false;
    const cookies = await page.context().cookies(APP_ORIGIN);
    const reading = request
      .post("/api/dives/import", {
        headers: { origin: APP_ORIGIN, cookie: cookies.map((c) => `${c.name}=${c.value}`).join("; ") },
        multipart: { file: { name: "logbook.sqlite", mimeType: "application/octet-stream", buffer: readFileSync(hostile) } },
        timeout: 40_000,
      })
      .finally(() => {
        done = true;
      });
    const times: number[] = [];
    while (!done) {
      const start = performance.now();
      const health = await request.get("/api/health", { timeout: 5_000 });
      expect(health.status()).toBe(200);
      times.push(performance.now() - start);
    }
    expect(await (await reading).json()).toEqual({ ok: false, errorCode: "UNRECOGNIZED_FILE" });
    // Que de verdad ha habido lectura: el proceso se corta a los 10 segundos.
    expect(times.reduce((sum, ms) => sum + ms, 0)).toBeGreaterThan(5_000);
    expect(Math.max(...times)).toBeLessThan(3_000);
  } finally {
    rmSync(path.dirname(hostile), { recursive: true, force: true });
  }
});
