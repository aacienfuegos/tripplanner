import { NO_STORE, getOAuthConfig, notConfiguredResponse } from "@/lib/oauth/config";
import { startDeviceAuthorization } from "@/lib/oauth/device";
import { readForm } from "@/lib/oauth/token-exchange";
import { RateLimiter, clientIp, tooManyRequests } from "@/lib/rate-limit";

// RFC 8628, 3.1. Anyone can call it, and each call stores a row.
const perIp = new RateLimiter(10, 60_000);

export async function POST(request: Request): Promise<Response> {
  const config = getOAuthConfig();
  if (!config) return notConfiguredResponse();

  const ipLimit = perIp.hit(clientIp(request.headers));
  if (ipLimit.limited) return tooManyRequests(ipLimit.retryAfterSeconds, NO_STORE);

  const params = await readForm(request);
  if (!params) return Response.json({ error: "invalid_request" }, { status: 400, headers: NO_STORE });
  try {
    const result = await startDeviceAuthorization(config, params, new Date());
    if (result.ok) return Response.json(result.body, { headers: NO_STORE });
    return Response.json({ error: result.error }, { status: result.error === "invalid_client" ? 401 : 400, headers: NO_STORE });
  } catch (error) {
    console.error("[oauth/device] server_error", error instanceof Error ? error.name : typeof error);
    return Response.json({ error: "server_error" }, { status: 500, headers: NO_STORE });
  }
}
