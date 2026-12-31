import "server-only";
import { spawn } from "node:child_process";
import path from "node:path";
import { createYielder } from "@/lib/yield";
import { MAX_CELL_CHARS, MAX_OUTPUT_BYTES, MAX_ROWS_PER_TABLE, TABLES } from "../../workers/divinglog-tables.mjs";

// The server never opens an uploaded file with SQLite: it starts
// workers/divinglog-reader.mjs, which reads it and prints its rows, and kills it
// if it takes too long or says too much. A worker thread wouldn't do, because
// terminate() doesn't interrupt a native call.

export class DivingLogFileError extends Error {}
// Another file is being read and the queue is full.
export class DivingLogBusyError extends Error {}

export type DivingLogCell = string | number | null;
export type DivingLogRow = Readonly<Record<string, DivingLogCell>>;
export type DivingLogTables = Readonly<Record<string, readonly DivingLogRow[]>>;

export const READ_TIMEOUT_MS = 10_000;
const MAX_HEAP_MB = 256;
const MAX_WAITING = 5;

// One read at a time in the whole server: each one may take a core and a few
// hundred MB until it is killed.
let reading = false;
const waiting: (() => void)[] = [];

async function acquire(): Promise<void> {
  if (!reading) {
    reading = true;
    return;
  }
  if (waiting.length >= MAX_WAITING) throw new DivingLogBusyError("Too many files waiting to be read");
  // release() hands the turn over without letting go of it.
  await new Promise<void>((resolve) => waiting.push(resolve));
}

function release(): void {
  const next = waiting.shift();
  if (next) next();
  else reading = false;
}

// Resolves only when the process is gone, also after killing it: until then its
// turn isn't free.
function runReader(file: string, timeoutMs: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const script = path.join(/*turbopackIgnore: true*/ process.cwd(), "workers", "divinglog-reader.mjs");
    // No shell, and no environment: a hole in SQLite would find neither
    // DATABASE_URL nor AUTH_SECRET there.
    const child = spawn(process.execPath, [`--max-old-space-size=${MAX_HEAP_MB}`, script, file], {
      env: {} as NodeJS.ProcessEnv,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let failure: string | null = null;
    const stop = (reason: string) => {
      failure ??= reason;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(() => stop("time"), timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT_BYTES) stop("size");
      else if (!failure) chunks.push(chunk);
    });
    child.on("error", () => {
      failure ??= "spawn";
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (failure || code !== 0) reject(new DivingLogFileError(`The reader stopped: ${failure ?? `exit ${code}`}`));
      else resolve(Buffer.concat(chunks));
    });
  });
}

// Past this a number is nonsense for every column, and PostgreSQL's integers
// end a little further on.
const MAX_NUMBER = 1_000_000_000;

function numberCell(value: unknown): number | null {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= MAX_NUMBER ? n : null;
}

// PostgreSQL stores neither NUL characters nor, in jsonb, half a surrogate pair,
// which is what cutting may leave.
function textCell(value: unknown): string | null {
  if (typeof value === "number") return String(value);
  return typeof value === "string" ? value.slice(0, MAX_CELL_CHARS).replaceAll("\0", "").toWellFormed() : null;
}

async function parseOutput(output: Buffer): Promise<DivingLogTables> {
  const tables: Record<string, DivingLogRow[]> = Object.fromEntries(Object.keys(TABLES).map((name) => [name, []]));
  const pause = createYielder();
  let ended = false;
  for (let at = 0; at < output.length; ) {
    const newline = output.indexOf(10, at);
    if (newline === -1 || ended) throw new DivingLogFileError("Incomplete output");
    const line: unknown = JSON.parse(output.toString("utf8", at, newline));
    at = newline + 1;
    if (!Array.isArray(line)) throw new DivingLogFileError("Unexpected output");
    const [name, ...values] = line as unknown[];
    if (name === "end") {
      ended = true;
      continue;
    }
    if (typeof name !== "string" || !Object.hasOwn(TABLES, name)) throw new DivingLogFileError("Unexpected output");
    if (tables[name].length >= MAX_ROWS_PER_TABLE) throw new DivingLogFileError("Too many rows");
    tables[name].push(
      Object.fromEntries(
        Object.entries(TABLES[name]).map(([column, type], i) => [
          column,
          type === "number" ? numberCell(values[i]) : textCell(values[i]),
        ]),
      ),
    );
    await pause();
  }
  if (!ended) throw new DivingLogFileError("Incomplete output");
  return tables;
}

export async function readDivingLogFile(file: string, { timeoutMs = READ_TIMEOUT_MS } = {}): Promise<DivingLogTables> {
  await acquire();
  try {
    const output = await runReader(file, timeoutMs);
    return await parseOutput(output).catch((error: unknown) => {
      if (error instanceof SyntaxError) throw new DivingLogFileError("Unexpected output");
      throw error;
    });
  } finally {
    release();
  }
}
