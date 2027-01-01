// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fakeOAuthDb } from "./helpers/fake-oauth-db";

vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
}));
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./helpers/fake-oauth-db")).fakeOAuthPrisma }));

import { auth } from "@/lib/auth";
import { POST as devicePost } from "@/app/api/oauth/device/route";
import { POST as tokenPost } from "@/app/api/oauth/token/route";
import { submitDeviceDecision, submitUserCode, type DeviceState } from "@/app/oauth/device/actions";
import { resolveClient } from "@/lib/oauth/clients";
import { importResource } from "@/lib/oauth/config";
import { DEVICE_CLIENT_ID, MAX_LIVE_DEVICE_CODES, claimUserCode, decideDevice, readUserCode } from "@/lib/oauth/device";
import { revokeGrant } from "@/lib/oauth/grants";
import { fakeOAuthPrisma } from "./helpers/fake-oauth-db";
import { generateSecret, secretHash } from "@/lib/oauth/tokens";
import { verifyAccessToken, verifyImportToken } from "@/lib/oauth/verify";

const ISSUER = "https://trips.example.com";
const CONFIG = { issuer: ISSUER, resource: `${ISSUER}/api/mcp` };
const NOW = new Date("2027-01-10T12:00:00Z");
const MIN = 60_000;
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

let ips = 0;
const nextIp = () => `198.51.${Math.floor(++ips / 250)}.${ips % 250}`;
const post = (path: string, params: Record<string, string>, ip = nextIp()) =>
  new Request(`${ISSUER}${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": ip },
    body: new URLSearchParams(params).toString(),
  });

type Started = { device_code: string; user_code: string };
async function start(extra: Record<string, string> = {}): Promise<Started> {
  const res = await devicePost(post("/api/oauth/device", { client_id: DEVICE_CLIENT_ID, scope: "dives:import offline_access", ...extra }));
  expect(res.status).toBe(200);
  return res.json();
}
async function poll(deviceCode: string, extra: Record<string, string> = {}) {
  const res = await tokenPost(
    post("/api/oauth/token", { grant_type: DEVICE_GRANT, client_id: DEVICE_CLIENT_ID, device_code: deviceCode, ...extra }),
  );
  return { status: res.status, body: await res.json() };
}
async function refresh(token: string) {
  const res = await tokenPost(post("/api/oauth/token", { grant_type: "refresh_token", client_id: DEVICE_CLIENT_ID, refresh_token: token }));
  return { status: res.status, body: await res.json() };
}
const wait = (ms: number) => vi.setSystemTime(Date.now() + ms);
async function approve(userCode: string, userId = "user-a", name = "") {
  const claimed = await claimUserCode(userId, userCode);
  expect(claimed).not.toBeNull();
  return decideDevice(userId, { ...claimed, decision: "allow", name });
}
async function connect(userId = "user-a") {
  const code = await start();
  expect(await approve(code.user_code, userId)).toBe("approved");
  const { status, body } = await poll(code.device_code);
  expect(status).toBe(200);
  return { code, tokens: body as { access_token: string; refresh_token: string; scope: string } };
}
const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};
const FIRST: DeviceState = { step: "code" };
const signedInAs = (id: string) => vi.mocked(auth).mockResolvedValue({ user: { id } } as never);

beforeEach(() => {
  vi.stubEnv("AUTH_URL", ISSUER);
  // Only the date: the fake database waits with real timers.
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  fakeOAuthDb.reset({ user: [{ id: "user-a" }, { id: "user-b" }, { id: "user-p", status: "PENDING" }, { id: "user-c" }] });
  signedInAs("user-a");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("POST /api/oauth/device", () => {
  it("gives the codes, stores only their hashes and offers no link with the code in it", async () => {
    const res = await devicePost(post("/api/oauth/device", { client_id: DEVICE_CLIENT_ID, scope: "dives:import" }));
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body).toEqual({
      device_code: expect.stringMatching(/^tpdc_[\w-]{43}$/),
      user_code: expect.stringMatching(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/),
      verification_uri: `${ISSUER}/oauth/device`,
      expires_in: 600,
      interval: 5,
    });
    const stored = JSON.stringify(fakeOAuthDb.dump());
    expect(stored).not.toContain(body.device_code);
    expect(stored).not.toContain(body.user_code.replace("-", ""));
    expect(fakeOAuthDb.rows("oAuthClient")).toEqual([
      expect.objectContaining({ clientId: DEVICE_CLIENT_ID, kind: "DEVICE", ownerUserId: null, redirectUris: [] }),
    ]);
  });

  it.each([
    ["another client", { client_id: "tpc_x", scope: "dives:import" }, 401, "invalid_client"],
    ["no client", { scope: "dives:import" }, 400, "invalid_request"],
    ["no scope", { client_id: DEVICE_CLIENT_ID }, 400, "invalid_scope"],
    ["a scope of the MCP", { client_id: DEVICE_CLIENT_ID, scope: "dives:import dives:read" }, 400, "invalid_scope"],
    ["the MCP resource", { client_id: DEVICE_CLIENT_ID, scope: "dives:import", resource: CONFIG.resource }, 400, "invalid_target"],
  ])("rejects %s", async (_name, params, status, error) => {
    const res = await devicePost(post("/api/oauth/device", params as Record<string, string>));
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error });
    expect(fakeOAuthDb.rows("oAuthDeviceCode")).toHaveLength(0);
  });

  it("limits each address to 10 a minute, and an IPv6 one by its /64", async () => {
    for (let i = 0; i < 10; i++) {
      const res = await devicePost(post("/api/oauth/device", { client_id: DEVICE_CLIENT_ID, scope: "dives:import" }, `2001:db8:9:9::${i + 1}`));
      expect(res.status).toBe(200);
    }
    const res = await devicePost(post("/api/oauth/device", { client_id: DEVICE_CLIENT_ID, scope: "dives:import" }, "2001:db8:9:9:ffff::1"));
    expect(res.status).toBe(429);
  });

  it("makes room by dropping the oldest code nobody has written, never a claimed one", async () => {
    await start();
    const client = fakeOAuthDb.rows("oAuthClient")[0];
    const row = (n: number, extra = {}) => ({
      deviceCodeHash: `d${n}`,
      userCodeHash: `u${n}`,
      clientId: client.id,
      scopes: ["dives:import"],
      createdAt: new Date(NOW.getTime() - (MAX_LIVE_DEVICE_CODES - n)),
      expiresAt: new Date(NOW.getTime() + MIN),
      ...extra,
    });
    fakeOAuthDb.reset({
      user: [{ id: "user-a" }],
      oAuthClient: [client],
      oAuthDeviceCode: Array.from({ length: MAX_LIVE_DEVICE_CODES }, (_, n) => row(n, n === 0 ? { userId: "user-a" } : {})),
    });
    await start();
    const hashes = fakeOAuthDb.rows("oAuthDeviceCode").map((r) => r.deviceCodeHash);
    expect(hashes).toHaveLength(MAX_LIVE_DEVICE_CODES);
    expect(hashes).toContain("d0");
    expect(hashes).not.toContain("d1");
    expect(hashes).toContain("d2");
  });
});

describe("the whole flow (CA1)", () => {
  it("connects with a name and the import permission only, and renews", async () => {
    const code = await start();
    expect((await poll(code.device_code)).body).toEqual({ error: "authorization_pending" });
    expect(await approve(code.user_code.toLowerCase().replace("-", " "), "user-a", "  Portátil  ")).toBe("approved");
    expect(fakeOAuthDb.rows("agentGrant")).toEqual([
      expect.objectContaining({ userId: "user-a", name: "Portátil", allTrips: false, scopes: ["dives:import", "offline_access"] }),
    ]);
    expect(fakeOAuthDb.rows("agentGrantTrip")).toHaveLength(0);

    const { body } = await poll(code.device_code);
    expect(body).toMatchObject({ token_type: "Bearer", scope: "dives:import offline_access" });
    const grantId = fakeOAuthDb.rows("agentGrant")[0].id;
    expect(await verifyImportToken(CONFIG, body.access_token, new Date())).toEqual({ userId: "user-a", grantId });

    const renewed = await refresh(body.refresh_token);
    expect(renewed.status).toBe(200);
    expect(await verifyImportToken(CONFIG, renewed.body.access_token, new Date())).toEqual({ userId: "user-a", grantId });
  });

  it("asks to slow down, remembers it, and doesn't count waiting as failures", async () => {
    const { device_code } = await start();
    expect((await poll(device_code)).body.error).toBe("authorization_pending");
    wait(1000);
    expect((await poll(device_code)).body.error).toBe("slow_down");
    expect(fakeOAuthDb.rows("oAuthDeviceCode")[0].intervalSeconds).toBe(10);
    wait(6000);
    expect((await poll(device_code)).body.error).toBe("slow_down");
    for (let i = 0; i < 30; i++) {
      wait(15_000);
      expect((await poll(device_code)).body.error).toBe("authorization_pending");
    }
  });
});

describe("no access (CA2)", () => {
  it.each(["user-p", "nobody"])("not for %s, in either step", async (id) => {
    const { user_code } = await start();
    signedInAs(id);
    await expect(submitUserCode(FIRST, form({ userCode: user_code }))).rejects.toThrow(/NEXT_REDIRECT/);
    await expect(submitDeviceDecision(FIRST, form({ userCode: user_code, decision: "allow" }))).rejects.toThrow(/NEXT_REDIRECT/);
    expect(fakeOAuthDb.rows("agentGrant")).toHaveLength(0);
  });

  it("not if the user stops being approved before the exchange", async () => {
    const code = await start();
    await approve(code.user_code);
    fakeOAuthDb.rows("user")[0].status = "DENIED";
    expect((await poll(code.device_code)).body.error).toBe("invalid_grant");
    expect(fakeOAuthDb.rows("oAuthToken")).toHaveLength(0);
  });

  it("not with an expired code", async () => {
    const code = await start();
    const claimed = await claimUserCode("user-a", code.user_code);
    wait(10 * MIN);
    expect(await claimUserCode("user-a", code.user_code)).toBeNull();
    expect(await decideDevice("user-a", { ...claimed, decision: "allow" })).toBe("expired");
    expect((await poll(code.device_code)).body.error).toBe("expired_token");
  });

  it("not twice with the same code", async () => {
    const { code } = await connect();
    expect((await poll(code.device_code)).body.error).toBe("invalid_grant");
    expect(await claimUserCode("user-a", code.user_code)).toBeNull();
    expect(fakeOAuthDb.rows("agentGrant")).toHaveLength(1);
    expect(fakeOAuthDb.rows("oAuthToken")).toHaveLength(2);
  });

  it("gives tokens once when the program asks twice at the same time", async () => {
    const code = await start();
    await approve(code.user_code);
    const answers = await Promise.all([poll(code.device_code), poll(code.device_code)]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 400]);
  });

  it("not with a cancelled code", async () => {
    const code = await start();
    const claimed = await claimUserCode("user-a", code.user_code);
    expect(await decideDevice("user-a", { ...claimed, decision: "deny" })).toBe("denied");
    expect((await poll(code.device_code)).body.error).toBe("access_denied");
    expect(await decideDevice("user-a", { ...claimed, decision: "allow" })).toBe("expired");
    expect(fakeOAuthDb.rows("agentGrant")).toHaveLength(0);
  });

  it("not without the token of the page, nor by someone other than who wrote the code", async () => {
    const code = await start();
    const claimed = await claimUserCode("user-a", code.user_code);
    expect(await claimUserCode("user-b", code.user_code)).toBeNull();
    expect(await decideDevice("user-b", { ...claimed, decision: "allow" })).toBe("expired");
    expect(await decideDevice("user-a", { ...claimed, csrfToken: "x", decision: "allow" })).toBe("invalid");
    expect(await decideDevice("user-a", { userCode: claimed!.userCode, decision: "allow" })).toBe("invalid");
    expect(fakeOAuthDb.rows("agentGrant")).toHaveLength(0);
  });

  it("not over 10 connections, and the code can still be used after revoking one", async () => {
    const code = await start();
    const clientId = fakeOAuthDb.rows("oAuthClient")[0].id;
    for (let i = 0; i < 10; i++) {
      await fakeOAuthPrisma.agentGrant.create({ data: { userId: "user-a", clientId, scopes: ["dives:import"] } });
    }
    expect(await approve(code.user_code)).toBe("limit");
    fakeOAuthDb.rows("agentGrant").pop();
    expect(await approve(code.user_code)).toBe("approved");
  });

  it("stops after five wrong codes in ten minutes, for that user only; right ones don't count", async () => {
    signedInAs("user-c");
    for (let i = 0; i < 6; i++) {
      const { user_code } = await start();
      expect((await submitUserCode(FIRST, form({ userCode: user_code }))).step).toBe("confirm");
    }
    for (let i = 0; i < 5; i++) {
      expect(await submitUserCode(FIRST, form({ userCode: "BCDF-GHJK" }))).toEqual({ step: "code", error: "code" });
    }
    const { user_code } = await start();
    expect(await submitUserCode(FIRST, form({ userCode: user_code }))).toEqual({ step: "code", error: "too_many", minutes: 10 });
    signedInAs("user-b");
    expect((await submitUserCode(FIRST, form({ userCode: user_code }))).step).toBe("confirm");
  });

  it("not in /oauth/authorize with the client of the devices", async () => {
    await start();
    expect(await resolveClient(DEVICE_CLIENT_ID, new Date())).toBeNull();
  });
});

describe("revoking (CA12)", () => {
  it("between authorizing and the exchange leaves nothing to exchange", async () => {
    const code = await start();
    await approve(code.user_code);
    await revokeGrant(fakeOAuthPrisma as never, fakeOAuthDb.rows("agentGrant")[0].id as string, "USER", new Date());
    expect(fakeOAuthDb.rows("oAuthDeviceCode")).toHaveLength(0);
    expect((await poll(code.device_code)).body.error).toBe("invalid_grant");
  });

  it("stops the next upload and the renewal", async () => {
    const { tokens } = await connect();
    await revokeGrant(fakeOAuthPrisma as never, fakeOAuthDb.rows("agentGrant")[0].id as string, "USER", new Date());
    expect(await verifyImportToken(CONFIG, tokens.access_token, new Date())).toBeNull();
    expect((await refresh(tokens.refresh_token)).body.error).toBe("invalid_grant");
  });

  it("happens by itself when a spent refresh token comes back", async () => {
    const { tokens } = await connect();
    const renewed = await refresh(tokens.refresh_token);
    expect((await refresh(tokens.refresh_token)).body.error).toBe("invalid_grant");
    expect(await verifyImportToken(CONFIG, renewed.body.access_token, new Date())).toBeNull();
  });
});

describe("each token in its place (CA3)", () => {
  it("the import one is not valid for the MCP", async () => {
    const { tokens } = await connect();
    expect(await verifyAccessToken(CONFIG, tokens.access_token, new Date())).toBeNull();
  });

  const mcpToken = async (scopes: string[], resource: string) => {
    const token = generateSecret("tpat_");
    await fakeOAuthPrisma.oAuthClient.create({ data: { id: "mcp", clientId: "tpc_x", ownerUserId: "user-a" } });
    await fakeOAuthPrisma.agentGrant.create({ data: { id: "g-mcp", userId: "user-a", clientId: "mcp", scopes } });
    await fakeOAuthPrisma.oAuthToken.create({
      data: { tokenHash: secretHash(token), kind: "ACCESS", grantId: "g-mcp", resource, expiresAt: new Date(NOW.getTime() + MIN) },
    });
    return token;
  };

  it("one of the MCP with dives:write is not valid to import, whatever its resource", async () => {
    expect(await verifyImportToken(CONFIG, await mcpToken(["dives:write"], CONFIG.resource), NOW)).toBeNull();
    fakeOAuthDb.reset({ user: [{ id: "user-a" }] });
    expect(await verifyImportToken(CONFIG, await mcpToken(["dives:write"], importResource(CONFIG)), NOW)).toBeNull();
  });

  it("one of staging is not valid in production, nor its refresh token", async () => {
    const { tokens } = await connect();
    const other = { issuer: "https://staging.example.com", resource: "https://staging.example.com/api/mcp" };
    expect(await verifyImportToken(other, tokens.access_token, new Date())).toBeNull();
    vi.stubEnv("AUTH_URL", other.issuer);
    expect((await refresh(tokens.refresh_token)).body.error).toBe("invalid_target");
  });
});

describe("readUserCode", () => {
  it.each(["BCDFGHJK", "bcdf-ghjk", " bcdf ghjk ", "BCDF–GHJK"])("reads %s", (value) => {
    expect(readUserCode(value)).toBe("BCDFGHJK");
  });
  it.each(["BCDFGHJ", "BCDFGHJA", "BCDFGHJKL", "", null, "B".repeat(50)])("doesn't read %s", (value) => {
    expect(readUserCode(value)).toBeNull();
  });
});

it("writes nothing in the logs (CA13)", async () => {
  const spies = (["log", "warn", "error", "info"] as const).map((m) => vi.spyOn(console, m));
  const { code, tokens } = await connect();
  await poll(code.device_code);
  await refresh(tokens.refresh_token);
  const written = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
  for (const secret of [code.device_code, code.user_code, tokens.access_token, tokens.refresh_token]) {
    expect(written).not.toContain(secret);
  }
});
