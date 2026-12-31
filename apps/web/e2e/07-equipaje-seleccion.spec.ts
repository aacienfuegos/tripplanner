import type { Page } from "@playwright/test";
import { es } from "@/i18n";
import { test, expect } from "./support/fixtures";
import { loginDevAdmin } from "./support/auth";
import { attachScreenshot } from "./support/layout";

const SUITCASE = "E2E Cabina";
const JERSEY = "E2E Jersey";
const GAFAS = "E2E Gafas";
const CEPILLO = "E2E Cepillo";

// El formulario se cierra tras cada alta: si sigue abierto, React lo vacía al
// terminar la acción y puede borrar lo escrito para el objeto siguiente.
async function addItem(page: Page, name: string) {
  await page.getByRole("button", { name: es.addPackingItem }).click();
  const input = page.getByPlaceholder(es.itemNamePlaceholder);
  await input.fill(name);
  await page.getByRole("button", { name: es.add, exact: true }).click();
  await expect(page.getByRole("checkbox", { name })).toBeVisible();
  await page.getByRole("button", { name: es.cancel, exact: true }).click();
  await expect(input).toBeHidden();
}

test("equipaje: la selección actúa solo sobre lo que dejan ver la búsqueda y el filtro", async ({ page }, testInfo) => {
  const row = (name: string) => page.locator("label").filter({ hasText: name });
  const checkbox = (name: string) => page.getByRole("checkbox", { name });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const count = (n: number) => page.getByText(es.packingSelectedCount(n), { exact: true });
  const search = page.getByRole("searchbox", { name: es.packingSearchPlaceholder });
  const dialog = page.getByRole("dialog");

  await loginDevAdmin(page);
  await page.goto("/trips/new");
  await page.locator("#name").fill(`E2E Equipaje ${Date.now()}`);
  await page.locator("#startDate").fill("2027-04-01");
  await page.locator("#endDate").fill("2027-04-05");
  await page.getByRole("button", { name: es.createTrip }).click();
  await page.waitForURL(/\/trips\/(?!new$)[^/]+$/);
  const tripPath = new URL(page.url()).pathname;

  await page.goto(`${tripPath}/packing`);
  await button(es.newSuitcase).click();
  await dialog.getByLabel(es.suitcaseNameLabel).fill(SUITCASE);
  await dialog.getByRole("button", { name: es.save }).click();
  await expect(dialog).toBeHidden();
  for (const name of [JERSEY, GAFAS, CEPILLO]) await addItem(page, name);

  // Con una búsqueda: cuenta 1, sin ella vuelve a 3, y mover solo mueve el encontrado.
  await button(es.packingSelect).click();
  await checkbox(JERSEY).click();
  await checkbox(GAFAS).click();
  await search.fill("cepillo");
  await checkbox(CEPILLO).click();
  await expect(count(1)).toBeVisible();
  await attachScreenshot(page, testInfo, "equipaje-seleccion-busqueda");
  await search.fill("");
  await expect(count(3)).toBeVisible();
  await search.fill("cepillo");
  await expect(count(1)).toBeVisible();
  await button(es.packingMoveToSuitcase).click();
  await dialog.getByRole("button", { name: SUITCASE }).click();
  await expect(row(CEPILLO)).toContainText(SUITCASE);
  // El modo de selección se cierra al terminar la acción.
  await expect(button(es.packingSelect)).toBeVisible();
  await search.fill("");
  await expect(row(JERSEY)).toBeVisible();
  await expect(row(JERSEY)).not.toContainText(SUITCASE);
  await expect(row(GAFAS)).not.toContainText(SUITCASE);

  // Con "Solo lo que falta por meter": lo metido, aunque esté seleccionado, ni se cuenta ni se borra.
  await checkbox(GAFAS).click();
  await expect(checkbox(GAFAS)).toBeChecked();
  await button(es.packingSelect).click();
  await checkbox(JERSEY).click();
  await checkbox(GAFAS).click();
  await expect(count(2)).toBeVisible();
  await button(es.packingOnlyPending).click();
  await expect(count(1)).toBeVisible();
  await button(es.delete).click();
  await expect(dialog.getByText(es.confirmDeletePackingItems(1), { exact: true })).toBeVisible();
  await attachScreenshot(page, testInfo, "equipaje-seleccion-filtro-borrar");
  await dialog.getByRole("button", { name: es.delete }).click();
  await expect(row(JERSEY)).toHaveCount(0);
  await button(es.packingOnlyPending).click();
  await expect(row(GAFAS)).toBeVisible();
  await expect(row(CEPILLO)).toBeVisible();

  await page.goto(`${tripPath}/edit`);
  await page.getByRole("button", { name: es.deleteTrip }).click();
  await dialog.getByRole("button", { name: es.delete }).click();
  await page.waitForURL(/\/trips$/);
});
