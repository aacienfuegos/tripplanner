import type { Page } from "@playwright/test";
import { Client } from "pg";
import { en, es, type WebLocale } from "@/i18n";
import { test, expect } from "./support/fixtures";
import { useOAuthServerSession } from "./support/auth";
import { requireEnv } from "./support/env";
import { attachScreenshot, expectNoHorizontalOverflow } from "./support/layout";
import { OAUTH_ORIGIN } from "./support/network";
import { DEV_ADMIN } from "./support/users";

// Una sola palabra más ancha que la columna a 390 px, sin guiones por los que partirla.
const LONG_HOST = "agentedeviajesconunnombrelarguisimo.integraciones.example.test";

// El registrado a mano enseña una fecha ("31 de diciembre de 2026"); el CIMD, el dominio de su
// client_id. Con el documento recién guardado, el servidor no lo descarga.
const MANUAL = {
  id: "e2e-cliente-manual",
  clientId: "tpc_e2eConsentimiento00000",
  kind: "MANUAL",
  name: "E2E Agente",
  redirectUri: "https://agente.example.test/callback",
  ownerUserId: DEV_ADMIN.id,
} as const;
const LONG_DOMAIN = {
  id: "e2e-cliente-cimd",
  clientId: `https://${LONG_HOST}/client.json`,
  kind: "CIMD",
  name: "E2E Agente de dominio largo",
  redirectUri: `https://${LONG_HOST}/callback`,
  ownerUserId: null,
} as const;

test.skip(process.env.E2E_EXTERNAL_SERVER === "true", "la imagen se prueba con un AUTH_URL http, sin servidor OAuth");
test.use({ viewport: { width: 390, height: 844 } });

test.beforeAll(async () => {
  const client = new Client({ connectionString: requireEnv("DATABASE_URL") });
  await client.connect();
  try {
    for (const c of [MANUAL, LONG_DOMAIN]) {
      await client.query(
        `INSERT INTO "OAuthClient" (id, "clientId", kind, name, "redirectUris", "ownerUserId", "metadataFetchedAt", "createdAt")
         VALUES ($1, $2, $3::"OAuthClientKind", $4, ARRAY[$5], $6, now(), '2026-12-31T12:00:00')
         ON CONFLICT ("clientId") DO UPDATE SET "metadataFetchedAt" = now()`,
        [c.id, c.clientId, c.kind, c.name, c.redirectUri, c.ownerUserId],
      );
    }
  } finally {
    await client.end();
  }
});

async function openConsent(page: Page, client: { clientId: string; redirectUri: string }, locale: WebLocale) {
  await useOAuthServerSession(page.context());
  await page.context().addCookies([{ name: "locale", value: locale, url: OAUTH_ORIGIN }]);
  const params = new URLSearchParams({
    response_type: "code",
    client_id: client.clientId,
    redirect_uri: client.redirectUri,
    code_challenge: "E".repeat(43),
    code_challenge_method: "S256",
    scope: "trips:read trips:write dives:read offline_access",
  });
  await page.goto(`${OAUTH_ORIGIN}/oauth/authorize?${params}`);
  await expect(page.getByText((locale === "es" ? es : en).agentsConsentTitle, { exact: true })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", locale);
}

// Las palabras del dominio y del destino que ocupan más de una línea, y si algo se sale de su hueco.
function measureDetails(page: Page) {
  return page.locator("dl dd").evaluateAll((cells) => ({
    overflows: cells.some((cell) => cell.scrollWidth > cell.clientWidth),
    split: cells.flatMap((cell) => {
      const text = cell.firstChild;
      if (!text) return [];
      return [...(text.textContent ?? "").matchAll(/\S+/g)].flatMap((word) => {
        const range = document.createRange();
        range.setStart(text, word.index);
        range.setEnd(text, word.index + word[0].length);
        const lines = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)));
        return lines.size > 1 ? [word[0]] : [];
      });
    }),
  }));
}

for (const locale of ["es", "en"] as const) {
  test(`consentimiento a 390 px (${locale}): no parte palabras normales`, async ({ page }, testInfo) => {
    await openConsent(page, MANUAL, locale);
    await expect(page.locator("dl dd").first()).toContainText(locale === "es" ? "diciembre" : "December");
    await attachScreenshot(page, testInfo, `390px-consentimiento-${locale}`);
    expect(await measureDetails(page)).toEqual({ overflows: false, split: [] });
    await expectNoHorizontalOverflow(page, `consentimiento ${locale}`);
  });

  test(`consentimiento a 390 px (${locale}): un dominio largo no desborda`, async ({ page }, testInfo) => {
    await openConsent(page, LONG_DOMAIN, locale);
    await attachScreenshot(page, testInfo, `390px-consentimiento-dominio-largo-${locale}`);
    expect(await measureDetails(page)).toEqual({ overflows: false, split: [LONG_HOST, LONG_HOST] });
    await expectNoHorizontalOverflow(page, `consentimiento con dominio largo ${locale}`);
  });
}
