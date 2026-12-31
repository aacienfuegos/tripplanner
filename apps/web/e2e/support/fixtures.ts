import { test as base, expect, type BrowserContext } from "@playwright/test";
import { ALLOWED_BLOCKED_HOSTS, APP_ORIGINS } from "./network";

// Para los contextos que abre la propia prueba (browser.newContext()), que no pasan por la fixture.
export async function blockExternalRequests(context: BrowserContext): Promise<() => void> {
  const blockedHosts = new Set<string>();
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (APP_ORIGINS.includes(url.origin)) return route.continue();
    blockedHosts.add(url.hostname);
    return route.abort("blockedbyclient");
  });
  return () => {
    const unexpected = [...blockedHosts].filter((host) => !ALLOWED_BLOCKED_HOSTS.includes(host));
    expect(unexpected, "peticiones externas no previstas").toEqual([]);
  };
}

export const test = base.extend<{ blockExternalRequests: void }>({
  blockExternalRequests: [
    async ({ context }, use) => {
      const expectNoUnexpectedRequests = await blockExternalRequests(context);
      await use();
      expectNoUnexpectedRequests();
    },
    { auto: true },
  ],
});

export { expect };
