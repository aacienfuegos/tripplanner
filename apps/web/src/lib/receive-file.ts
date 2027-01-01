import "server-only";
import { promises as fs } from "node:fs";

export type ReceiveOutcome = "ok" | "empty" | "too_large" | "timeout" | "aborted";

// Writes the body of a request to a new file as it arrives, counting: it never
// holds the whole of it in memory, and it stops at the limit whatever
// Content-Length says, or when the time is up. The caller deletes the file.
export async function receiveFile(
  request: Request,
  path: string,
  { maxBytes, timeoutMs }: { readonly maxBytes: number; readonly timeoutMs: number },
): Promise<ReceiveOutcome> {
  if (!request.body) return "empty";
  const reader = request.body.getReader();
  const file = await fs.open(path, "wx", 0o600);
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  let size = 0;
  try {
    for (;;) {
      const next = await Promise.race([reader.read().catch(() => "aborted" as const), deadline]);
      if (next === "timeout" || next === "aborted") return next;
      if (next.done) return size === 0 ? "empty" : "ok";
      size += next.value.byteLength;
      if (size > maxBytes) return "too_large";
      await file.writeFile(next.value);
    }
  } finally {
    clearTimeout(timer);
    // Without waiting: on a dead connection it may never settle.
    reader.cancel().catch(() => {});
    await file.close();
  }
}
