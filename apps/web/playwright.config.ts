import { defineConfig, devices } from "@playwright/test";
import { OAUTH_AUTH_URL, OAUTH_ORIGIN } from "./e2e/support/network";

// Contra `next start` (build de producción), como recomienda la guía de Next:
// el dev server compila cada ruta en la primera visita y alarga los timeouts.
export default defineConfig({
  testDir: "e2e",
  // Las pruebas comparten la base de datos sembrada: una detrás de otra.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  timeout: 60_000,
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  outputDir: "test-results",
  globalSetup: "./e2e/global-setup.ts",
  use: {
    baseURL: "http://localhost:3000",
    locale: "es-ES",
    screenshot: "on",
    trace: "retain-on-failure",
    video: "retain-on-failure",
    serviceWorkers: "block",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  // Con E2E_EXTERNAL_SERVER=true las pruebas van contra lo que ya responda en el puerto 3000: la
  // imagen Docker, en .github/actions/probar-imagen.
  webServer:
    process.env.E2E_EXTERNAL_SERVER === "true"
      ? undefined
      : [
          {
            command: "npm run start",
            url: "http://localhost:3000",
            reuseExistingServer: !process.env.CI,
            timeout: 120_000,
            stdout: "pipe",
          },
          // El consentimiento exige un AUTH_URL https (src/lib/oauth/config.ts). Se espera a los
          // metadatos porque las páginas redirigen a ese https, donde no escucha nadie.
          {
            command: `npm run start -- -p ${new URL(OAUTH_ORIGIN).port}`,
            url: `${OAUTH_ORIGIN}/.well-known/oauth-authorization-server`,
            env: { AUTH_URL: OAUTH_AUTH_URL },
            reuseExistingServer: !process.env.CI,
            timeout: 120_000,
            stdout: "pipe",
          },
        ],
});
