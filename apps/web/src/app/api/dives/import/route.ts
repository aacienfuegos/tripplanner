import { NextResponse } from "next/server";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { requireUser } from "@/lib/action-auth";
import { divingLogImportPayloadSchema } from "@/lib/schemas";
import { parseDivingLogDatabase, DivingLogBusyError, DivingLogFileError } from "@/lib/divinglog-parser";
import type { DivingLogParseResponse } from "@/actions/dive-import";

// Route Handler, no Server Action: evita el protocolo RSC de serialización
// de argumentos (FormData+File como argumento directo de una Server
// Function), que el ruleset gestionado de Cloudflare fingerprinting como
// "React - Leaking Server Functions" bloqueaba en /dives.
const MAX_FILE_SIZE_BYTES = 50 * 1024 * 1024;

// Los Server Actions comprueban Origin vs Host automáticamente contra CSRF;
// un Route Handler no lo hace por defecto, así que se replica aquí.
function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export async function POST(request: Request): Promise<NextResponse<DivingLogParseResponse>> {
  if (!isSameOrigin(request)) {
    return NextResponse.json({ ok: false, errorCode: "UNKNOWN" }, { status: 403 });
  }

  await requireUser();

  const formData = await request.formData();
  const file = formData.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ ok: false, errorCode: "NO_FILE" });
  }
  if (file.size === 0) {
    return NextResponse.json({ ok: false, errorCode: "EMPTY_FILE" });
  }
  if (file.size > MAX_FILE_SIZE_BYTES) {
    return NextResponse.json({ ok: false, errorCode: "FILE_TOO_LARGE", maxSizeMb: MAX_FILE_SIZE_BYTES / (1024 * 1024) });
  }

  // Written in a directory of its own in the OS temp dir and opened readonly by
  // the reader, in another process — never executed, never written back to.
  // Removed in `finally` even if parsing throws partway through (issue #169's
  // explicit security requirement), with whatever SQLite left beside it.
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "divinglog-import-"));
  try {
    const tmpPath = path.join(dir, "logbook.sqlite");
    await fs.writeFile(tmpPath, Buffer.from(await file.arrayBuffer()), { mode: 0o600 });

    const raw = await parseDivingLogDatabase(tmpPath);
    const payload = divingLogImportPayloadSchema.parse({
      sites: raw.sites,
      logs: raw.entries,
      certifications: raw.certifications,
      trips: raw.trips,
    });

    if (
      payload.sites.length === 0 &&
      payload.logs.length === 0 &&
      payload.certifications.length === 0 &&
      payload.trips.length === 0
    ) {
      return NextResponse.json({ ok: false, errorCode: "EMPTY_PAYLOAD" });
    }

    return NextResponse.json({ ok: true, payload });
  } catch (error) {
    if (error instanceof DivingLogBusyError) {
      return NextResponse.json({ ok: false, errorCode: "BUSY" });
    }
    // Only a generic code crosses the response boundary.
    if (error instanceof DivingLogFileError) {
      return NextResponse.json({ ok: false, errorCode: "UNRECOGNIZED_FILE" });
    }
    if (error instanceof z.ZodError) {
      return NextResponse.json({ ok: false, errorCode: "UNRECOGNIZED_FILE" });
    }
    return NextResponse.json({ ok: false, errorCode: "UNKNOWN" });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
