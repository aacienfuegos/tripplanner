import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ZodError } from "zod";
import { DivingLogBusyError, DivingLogFileError, convertDivingLog } from "@/lib/divinglog-parser";
import { readDivingLogFile } from "@/lib/divinglog-reader";
import { NO_STORE, getOAuthConfig, notConfiguredResponse } from "@/lib/oauth/config";
import { verifyImportToken } from "@/lib/oauth/verify";
import { RateLimiter, tooManyRequests } from "@/lib/rate-limit";
import { receiveFile } from "@/lib/receive-file";
import { SyncLimitError, SyncRevokedError, readSyncFile, syncDivingLog } from "@/lib/services/dive-sync";

// A device uploads its whole Diving Log file, raw: with no multipart it can be
// written to disk as it arrives.
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const RECEIVE_MS = 60_000;
const BUSY_RETRY_SECONDS = 30;

// Per user and not per connection, so that ten connections don't make ten times
// as many.
const perUser = new RateLimiter(12, 60 * 60 * 1000);
// One import at a time in the whole server.
let importing = false;

const json = (status: number, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { ...NO_STORE, ...headers } });

const unauthorized = () => json(401, { error: "invalid_token" }, { "WWW-Authenticate": 'Bearer error="invalid_token"' });

const busy = () => tooManyRequests(BUSY_RETRY_SECONDS, NO_STORE);

function bearerToken(request: Request): string | null {
  return /^Bearer ([\w.~+/=-]+)$/i.exec(request.headers.get("authorization")?.trim() ?? "")?.[1] ?? null;
}

// Something else wrote the same row meanwhile: the web import doesn't take the
// lock. Nothing went in, and the next upload finds it already there.
const isUniqueConflict = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error && error.code === "P2002";

// Nothing of the file, nor of what SQLite says about it, leaves the server.
function failure(error: unknown): Response {
  if (error instanceof DivingLogBusyError || isUniqueConflict(error)) return busy();
  if (error instanceof DivingLogFileError || error instanceof ZodError) return json(400, { error: "unrecognized_file" });
  if (error instanceof SyncLimitError) return json(400, { error: "limit_exceeded", limit: error.limit });
  if (error instanceof SyncRevokedError) return unauthorized();
  console.error("[dives/sync] server_error", error instanceof Error ? error.name : typeof error);
  return json(500, { error: "server_error" });
}

export async function POST(request: Request): Promise<Response> {
  const config = getOAuthConfig();
  if (!config) return notConfiguredResponse();
  // Browsers send Origin and programs don't: a present one has to be ours.
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== config.issuer) return json(403, { error: "invalid_origin" });
  if (new URL(request.url).searchParams.has("access_token")) return json(400, { error: "invalid_request" });

  const token = bearerToken(request);
  const actor = token ? await verifyImportToken(config, token) : null;
  if (!actor) return unauthorized();

  if (importing) return busy();
  const limit = perUser.hit(actor.userId);
  if (limit.limited) return tooManyRequests(limit.retryAfterSeconds, NO_STORE);

  importing = true;
  try {
    if (!/^application\/octet-stream\s*(;|$)/i.test(request.headers.get("content-type") ?? "")) {
      return json(415, { error: "unsupported_media_type" });
    }
    if (Number(request.headers.get("content-length") ?? 0) > MAX_FILE_BYTES) return json(413, { error: "file_too_large" });

    // A directory of its own, for whatever SQLite leaves beside the file.
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "divinglog-sync-"));
    try {
      const file = path.join(dir, "logbook.sqlite");
      const received = await receiveFile(request, file, { maxBytes: MAX_FILE_BYTES, timeoutMs: RECEIVE_MS });
      if (received === "too_large") return json(413, { error: "file_too_large" });
      if (received === "timeout") return json(408, { error: "timeout" });
      if (received === "aborted") return json(400, { error: "invalid_request" });
      if (received === "empty") return json(400, { error: "empty_file" });

      const logbook = await readSyncFile(await convertDivingLog(await readDivingLogFile(file)));
      if (Object.values(logbook).every((rows) => rows.length === 0)) return json(400, { error: "empty_payload" });
      return json(200, await syncDivingLog(actor, logbook));
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  } catch (error) {
    return failure(error);
  } finally {
    importing = false;
  }
}
