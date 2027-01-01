// Where the sign-in page may send the user back: only the authorization
// endpoint, as a relative path, or the page where the code of a device is
// written, exactly and without a query. Anything else goes to the dashboard.
// Edge-safe, since auth.config.ts uses it too.
export const DEFAULT_CALLBACK = "/dashboard";
export const DEVICE_PATH = "/oauth/device";
const BASE = "http://callback.invalid";

export function safeCallbackUrl(value: unknown): string {
  if (typeof value !== "string" || value.length > 4096) return DEFAULT_CALLBACK;
  if (value === DEVICE_PATH) return DEVICE_PATH;
  if (!value.startsWith("/oauth/authorize?")) return DEFAULT_CALLBACK;
  if (value.includes("\\") || /[\u0000-\u001f\u007f]/.test(value)) return DEFAULT_CALLBACK;
  let url: URL;
  try {
    url = new URL(value, BASE);
  } catch {
    return DEFAULT_CALLBACK;
  }
  if (url.origin !== BASE || url.pathname !== "/oauth/authorize") return DEFAULT_CALLBACK;
  return url.pathname + url.search;
}
