export const APP_ORIGIN = "http://localhost:3000";

// El mismo build con un AUTH_URL https: sin él no hay servidor OAuth ni pantalla de consentimiento.
// Lo arranca playwright.config.ts, y se visita por http en este puerto.
export const OAUTH_ORIGIN = "http://localhost:3100";
export const OAUTH_AUTH_URL = "https://localhost:3100";

export const APP_ORIGINS: readonly string[] = [APP_ORIGIN, OAUTH_ORIGIN];

// Las teselas del mapa de /dives son las únicas peticiones externas previstas.
export const ALLOWED_BLOCKED_HOSTS: readonly string[] = ["tiles.openfreemap.org", "openmaptiles.github.io"];
