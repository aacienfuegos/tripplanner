import "server-only";
import { randomInt } from "node:crypto";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { MAX_NAME_LENGTH } from "@/lib/oauth/client-rules";
import { DEVICE_PATH } from "@/lib/oauth/callback-url";
import { IMPORT_SCOPE, MAX_ACTIVE_GRANTS, importResource, type OAuthConfig } from "@/lib/oauth/config";
import { activeGrantsWhere, lockUser } from "@/lib/oauth/grants";
import { checkGrant, fail, grantInclude, issueTokens, type TokenResult } from "@/lib/oauth/token-exchange";
import { generateSecret, randomToken, secretHash } from "@/lib/oauth/tokens";
import { timingSafeStringEqual } from "@/lib/timing-safe";

// The device flow (RFC 8628), for a program without a browser that uploads a
// Diving Log file: it shows a short code, the user writes it in /oauth/device
// with their session, and the program gets a token that only imports dives.

// One client for all the programs and all the users: public, with no owner and
// no redirect URI, so /oauth/authorize never accepts it (resolveClient).
export const DEVICE_CLIENT_ID = "tripplanner-divelog-sync";
const DEVICE_CLIENT_NAME = "Diving Log";

export const DEVICE_CODE_TTL_MS = 10 * 60 * 1000;
export const POLL_INTERVAL_SECONDS = 5;
const SLOW_DOWN_SECONDS = 5;
// A program that waits exactly the interval may arrive a little early.
const POLL_TOLERANCE_MS = 500;
// Approved in the last second, the program still has time to ask.
const REDEEM_MS = 60 * 1000;
export const MAX_LIVE_DEVICE_CODES = 1000;

// No vowels, so no words, and nothing that looks like another letter (RFC
// 8628, 6.1): 20 letters, 8 of them, 34.5 bits.
const USER_CODE_LETTERS = "BCDFGHJKLMNPQRSTVWXZ";
const USER_CODE_LENGTH = 8;
const USER_CODE = new RegExp(`^[${USER_CODE_LETTERS}]{${USER_CODE_LENGTH}}$`);

function generateUserCode(): string {
  return Array.from({ length: USER_CODE_LENGTH }, () => USER_CODE_LETTERS[randomInt(USER_CODE_LETTERS.length)]).join("");
}

export const showUserCode = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`;

// As the user writes it: in any case, with or without the hyphen.
export function readUserCode(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 40) return null;
  const code = value.toUpperCase().replace(/[\s\-‐-―]/g, "");
  return USER_CODE.test(code) ? code : null;
}

export type DeviceAuthorization = {
  readonly device_code: string;
  readonly user_code: string;
  readonly verification_uri: string;
  readonly expires_in: number;
  readonly interval: number;
};

export type DeviceRequestError = "invalid_request" | "invalid_client" | "invalid_scope" | "invalid_target";

export async function startDeviceAuthorization(
  config: OAuthConfig,
  params: URLSearchParams,
  now: Date,
): Promise<{ readonly ok: true; readonly body: DeviceAuthorization } | { readonly ok: false; readonly error: DeviceRequestError }> {
  const clientId = params.get("client_id");
  if (!clientId) return { ok: false, error: "invalid_request" };
  if (clientId !== DEVICE_CLIENT_ID) return { ok: false, error: "invalid_client" };
  const scopes = new Set((params.get("scope") ?? "").split(" ").filter(Boolean));
  if (!scopes.has(IMPORT_SCOPE) || [...scopes].some((scope) => scope !== IMPORT_SCOPE && scope !== "offline_access")) {
    return { ok: false, error: "invalid_scope" };
  }
  const resource = params.get("resource");
  if (resource !== null && resource !== importResource(config)) return { ok: false, error: "invalid_target" };

  // Made on first use and not in the migration: PostgreSQL doesn't let a new
  // enum value be used in the transaction that adds it.
  const client = await prisma.oAuthClient.upsert({
    where: { clientId: DEVICE_CLIENT_ID },
    create: { clientId: DEVICE_CLIENT_ID, kind: "DEVICE", name: DEVICE_CLIENT_NAME, redirectUris: [] },
    update: {},
    select: { id: true },
  });

  // Expired ones stay a while, so that their program hears expired_token.
  await prisma.oAuthDeviceCode.deleteMany({ where: { expiresAt: { lt: new Date(now.getTime() - DEVICE_CODE_TTL_MS) } } });
  // Full, the oldest one nobody has written makes room: rejecting the new one
  // would let a stranger keep everybody from connecting.
  if ((await prisma.oAuthDeviceCode.count({ where: { expiresAt: { gt: now } } })) >= MAX_LIVE_DEVICE_CODES) {
    const oldest = await prisma.oAuthDeviceCode.findFirst({
      where: { userId: null, expiresAt: { gt: now } },
      orderBy: { createdAt: "asc" },
      select: { deviceCodeHash: true },
    });
    if (oldest) await prisma.oAuthDeviceCode.deleteMany({ where: { deviceCodeHash: oldest.deviceCodeHash, userId: null } });
  }

  const deviceCode = generateSecret("tpdc_");
  const userCode = generateUserCode();
  await prisma.oAuthDeviceCode.create({
    data: {
      deviceCodeHash: secretHash(deviceCode),
      userCodeHash: secretHash(userCode),
      clientId: client.id,
      scopes: [...scopes],
      intervalSeconds: POLL_INTERVAL_SECONDS,
      createdAt: now,
      expiresAt: new Date(now.getTime() + DEVICE_CODE_TTL_MS),
    },
  });
  return {
    ok: true,
    // Without verification_uri_complete: the code has to be typed, so nobody
    // gets an authorization by sending a link.
    body: {
      device_code: deviceCode,
      user_code: showUserCode(userCode),
      verification_uri: `${config.issuer}${DEVICE_PATH}`,
      expires_in: DEVICE_CODE_TTL_MS / 1000,
      interval: POLL_INTERVAL_SECONDS,
    },
  };
}

const undecided = { approvedAt: null, deniedAt: null, consumedAt: null } as const;

// First step of the page. A code that doesn't exist, has expired, was decided or
// is being used by someone else gives the same null.
export async function claimUserCode(
  userId: string,
  rawCode: unknown,
  now: Date = new Date(),
): Promise<{ readonly userCode: string; readonly csrfToken: string } | null> {
  const code = readUserCode(rawCode);
  if (!code) return null;
  const csrfToken = randomToken();
  const { count } = await prisma.oAuthDeviceCode.updateMany({
    where: { userCodeHash: secretHash(code), ...undecided, expiresAt: { gt: now }, OR: [{ userId: null }, { userId }] },
    data: { userId, csrfTokenHash: secretHash(csrfToken) },
  });
  return count === 1 ? { userCode: showUserCode(code), csrfToken } : null;
}

const decisionSchema = z.object({
  userCode: z.string().max(40),
  csrfToken: z.string().max(100).default(""),
  decision: z.enum(["allow", "deny"]),
  name: z.string().trim().max(MAX_NAME_LENGTH).default(""),
});

export type DeviceDecision = "approved" | "denied" | "invalid" | "expired" | "limit";

// Second step: only whoever claimed the code, with the CSRF token of that page.
// The code is decided in the same transaction that creates the connection.
export async function decideDevice(userId: string, raw: unknown, now: Date = new Date()): Promise<DeviceDecision> {
  const parsed = decisionSchema.safeParse(raw);
  const code = parsed.success ? readUserCode(parsed.data.userCode) : null;
  if (!parsed.success || !code) return "invalid";
  const { csrfToken, decision, name } = parsed.data;

  const row = await prisma.oAuthDeviceCode.findUnique({ where: { userCodeHash: secretHash(code) } });
  if (!row || row.userId !== userId || !row.csrfTokenHash) return "expired";
  if (!timingSafeStringEqual(secretHash(csrfToken), row.csrfTokenHash)) return "invalid";
  const open = { deviceCodeHash: row.deviceCodeHash, userId, ...undecided, expiresAt: { gt: now } };

  if (decision === "deny") {
    const { count } = await prisma.oAuthDeviceCode.updateMany({ where: open, data: { deniedAt: now } });
    return count === 1 ? "denied" : "expired";
  }

  return prisma.$transaction(async (tx): Promise<DeviceDecision> => {
    await lockUser(tx, userId);
    if ((await tx.agentGrant.count({ where: activeGrantsWhere(userId, now) })) >= MAX_ACTIVE_GRANTS) return "limit";
    const expiresAt = new Date(Math.max(row.expiresAt.getTime(), now.getTime() + REDEEM_MS));
    const { count } = await tx.oAuthDeviceCode.updateMany({ where: open, data: { approvedAt: now, expiresAt } });
    if (count !== 1) return "expired";
    const grant = await tx.agentGrant.create({
      data: {
        userId,
        clientId: row.clientId,
        name: name || DEVICE_CLIENT_NAME,
        allTrips: false,
        scopes: row.scopes,
        lastUsedAt: now,
      },
      select: { id: true },
    });
    await tx.oAuthDeviceCode.updateMany({ where: { deviceCodeHash: row.deviceCodeHash }, data: { grantId: grant.id } });
    return "approved";
  });
}

type DeviceExchange = { readonly deviceCode: string; readonly clientId: string; readonly resource: string | null };

// What the program asks every few seconds until the user decides.
export async function exchangeDeviceCode(config: OAuthConfig, input: DeviceExchange, now: Date): Promise<TokenResult> {
  const deviceCodeHash = secretHash(input.deviceCode);
  const row = await prisma.oAuthDeviceCode.findUnique({
    where: { deviceCodeHash },
    include: { ...grantInclude, client: { select: { clientId: true } } },
  });
  if (!row || row.client.clientId !== input.clientId || row.consumedAt) return fail("invalid_grant");
  if (input.resource !== null && input.resource !== importResource(config)) return fail("invalid_target");
  if (row.deniedAt) return fail("access_denied");
  if (row.expiresAt <= now) return fail("expired_token");

  if (!row.approvedAt || !row.grant) {
    const early =
      row.lastPolledAt !== null &&
      now.getTime() - row.lastPolledAt.getTime() < row.intervalSeconds * 1000 - POLL_TOLERANCE_MS;
    await prisma.oAuthDeviceCode.updateMany({
      where: { deviceCodeHash },
      data: { lastPolledAt: now, ...(early ? { intervalSeconds: row.intervalSeconds + SLOW_DOWN_SECONDS } : {}) },
    });
    return fail(early ? "slow_down" : "authorization_pending");
  }

  const { grant } = row;
  const grantError = await checkGrant(grant, input.clientId, now);
  if (grantError) return fail(grantError);
  return prisma.$transaction(async (tx): Promise<TokenResult> => {
    // Revoking the connection deletes the code, so this also finds nothing then.
    const { count } = await tx.oAuthDeviceCode.updateMany({
      where: { deviceCodeHash, consumedAt: null, expiresAt: { gt: now } },
      data: { consumedAt: now },
    });
    if (count !== 1) return fail("invalid_grant");
    return { ok: true, body: await issueTokens(tx, grant, importResource(config), now) };
  });
}
