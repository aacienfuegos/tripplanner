// Run while the image is built (Dockerfile): the reader against a one-row file
// made here. If the reader or better-sqlite3 is missing, there is no image.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { TABLES } from "./divinglog-tables.mjs";

const dir = mkdtempSync(path.join(os.tmpdir(), "divinglog-check-"));
try {
  const file = path.join(dir, "check.sqlite");
  const db = new Database(file);
  for (const [table, columns] of Object.entries(TABLES)) {
    db.exec(`CREATE TABLE "${table}" (${Object.keys(columns).map((column) => `"${column}"`).join(", ")})`);
  }
  db.exec(`INSERT INTO Country (ID, Country) VALUES (1, 'Spain')`);
  db.close();

  const reader = fileURLToPath(new URL("./divinglog-reader.mjs", import.meta.url));
  const { status, stdout } = spawnSync(process.execPath, [reader, file], { env: {}, encoding: "utf8", timeout: 10_000 });
  if (status !== 0 || stdout !== '["Country",1,"Spain"]\n["end"]\n') {
    throw new Error(`divinglog-reader: status ${status}, output ${JSON.stringify(stdout)}`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
