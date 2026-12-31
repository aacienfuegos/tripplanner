// Reads a Diving Log SQLite file in a process of its own and writes its rows to
// stdout, one JSON array per line: ["Table", value, value…], and ["end"] last.
//
//   node divinglog-reader.mjs <file>
//
// The file is an upload opened with a whole SQL engine, and better-sqlite3 is
// synchronous: a forged b-tree can keep SQLite busy forever or fill the memory.
// Here that only costs this process, which the server kills when its time is up
// (src/lib/divinglog-reader.ts). It gets no environment variables, and on any
// error it just exits with 1: the server never shows SQLite's messages.
import { writeSync } from "node:fs";
import Database from "better-sqlite3";
import { MAX_CELL_BYTES, MAX_CELL_CHARS, MAX_OUTPUT_BYTES, MAX_ROWS_PER_TABLE, TABLES } from "./divinglog-tables.mjs";

const FLUSH_CHARS = 256 * 1024;
let pending = "";
let written = 0;

function flush() {
  const bytes = Buffer.from(pending);
  pending = "";
  written += bytes.length;
  if (written > MAX_OUTPUT_BYTES) throw new Error("too much output");
  // The parent's end of the pipe sets the pace: these writes block.
  for (let at = 0; at < bytes.length; ) at += writeSync(1, bytes, at);
}

function emit(row) {
  pending += JSON.stringify(row) + "\n";
  if (pending.length >= FLUSH_CHARS) flush();
}

// Only plain tables with stored columns: a view, a virtual table or a generated
// column would run SQL written by whoever made the file.
function checkTable(db, table, columns) {
  const found = db.prepare("SELECT type, rootpage FROM sqlite_schema WHERE name = ? COLLATE NOCASE LIMIT 2").all(table);
  if (found.length !== 1 || found[0].type !== "table" || !(found[0].rootpage > 0)) throw new Error("not a plain table");
  const stored = new Set();
  for (const column of db.prepare("SELECT name, hidden FROM pragma_table_xinfo(?)").iterate(table)) {
    if (column.hidden === 0) stored.add(String(column.name).toLowerCase());
  }
  if (!columns.every((column) => stored.has(column.toLowerCase()))) throw new Error("missing or generated column");
}

function cell(value) {
  if (typeof value === "number") return value;
  if (typeof value === "string") return value.length > MAX_CELL_CHARS ? value.slice(0, MAX_CELL_CHARS) : value;
  return null;
}

function read(file) {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  db.pragma("trusted_schema = OFF");
  for (const [table, columns] of Object.entries(TABLES)) checkTable(db, table, Object.keys(columns));
  for (const [table, columns] of Object.entries(TABLES)) {
    const list = Object.keys(columns).map(
      (column) => `CASE WHEN octet_length("${column}") <= ${MAX_CELL_BYTES} THEN "${column}" END`,
    );
    const order = table === "Tank" ? " ORDER BY 1, 2" : "";
    const rows = db.prepare(`SELECT ${list.join(", ")} FROM "${table}"${order} LIMIT ${MAX_ROWS_PER_TABLE}`).raw();
    for (const row of rows.iterate()) emit([table, ...row.map(cell)]);
  }
  emit(["end"]);
  flush();
}

try {
  read(process.argv[2]);
} catch {
  process.exit(1);
}
