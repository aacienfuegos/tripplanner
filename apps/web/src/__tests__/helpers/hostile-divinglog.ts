import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { TABLES } from "../../../workers/divinglog-tables.mjs";

// Diving Log files that are valid to look at and hostile to read (CA17). The
// b-tree ones are a port of the generators Seguridad attached to CIE-1171:
// interior pages that point many times to the same child, so a file of 1 MB
// has more rows than anyone can walk, and a cell that claims to be far longer
// than it is, with an overflow chain that loops on itself.

const PAGE = 4096;

// A view called Country that searches an FTS5 table, in the three ways FTS5
// accepts. trusted_schema = OFF only stops the first one (CIE-2761). The search
// is harmless: it finds one row.
const FTS_SEARCHES = {
  "fts-match": "ft WHERE ft MATCH 'a:hola'",
  "fts-equals": "ft WHERE ft = 'a:hola'",
  "fts-function": "ft('a:hola')",
} as const;

type FtsKind = keyof typeof FTS_SEARCHES;
export const FTS_KINDS = Object.keys(FTS_SEARCHES) as FtsKind[];

export type HostileKind = "tank" | "overflow" | "schema" | "cell" | "view" | "virtual" | "generated" | FtsKind;

const isFtsKind = (kind: HostileKind): kind is FtsKind => Object.hasOwn(FTS_SEARCHES, kind);

const RECURSIVE = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n)";

function ddl(table: string, kind: HostileKind): string {
  // Profile goes last, so the cell to forge is the last of its row.
  const columns = Object.keys(TABLES[table]).sort((a, b) => Number(a === "Profile") - Number(b === "Profile"));
  if (table === "Country" && kind === "view") return `CREATE VIEW Country AS ${RECURSIVE} SELECT i AS ID, 'x' AS Country FROM n`;
  if (table === "Country" && kind === "virtual") return "CREATE VIRTUAL TABLE Country USING rtree(ID, a, b)";
  if (table === "Country" && kind === "generated") {
    return "CREATE TABLE Country (ID INTEGER, Country TEXT GENERATED ALWAYS AS (hex(zeroblob(1000))) VIRTUAL)";
  }
  if (table === "Country" && isFtsKind(kind)) {
    return `CREATE VIEW Country AS SELECT rowid AS ID, a AS Country FROM ${FTS_SEARCHES[kind]}`;
  }
  return `CREATE TABLE "${table}" (${columns.map((column) => `"${column}"${column === "ID" ? " INTEGER PRIMARY KEY" : ""}`).join(", ")})`;
}

function readVarint(d: Buffer, at: number): [value: number, length: number] {
  let value = 0;
  for (let i = 0; i < 9; i++) {
    value = value * 128 + (d[at + i] & 127);
    if (d[at + i] < 128) return [value, i + 1];
  }
  throw new Error("varint too long");
}

function writeVarint(d: Buffer, at: number, value: number, length: number): void {
  for (let i = length - 1; i >= 0; i--) {
    d[at + i] = (value % 128) | (i < length - 1 ? 128 : 0);
    value = Math.floor(value / 128);
  }
  if (value !== 0) throw new Error("varint doesn't fit");
}

// An interior page whose cells all point to `child`.
function interiorPage(child: number, cells: number, offset = 0): Buffer {
  const page = Buffer.alloc(PAGE);
  let position = PAGE;
  for (let i = 0; i < cells; i++) {
    position -= 5;
    page.writeUInt32BE(child, position);
    page[position + 4] = 1;
    page.writeUInt16BE(position, offset + 12 + 2 * i);
  }
  page[offset] = 5;
  page.writeUInt16BE(cells, offset + 3);
  page.writeUInt16BE(position, offset + 5);
  page.writeUInt32BE(child, offset + 8);
  return page;
}

function repeatPages(d: Buffer, root: number, levels: number): Buffer {
  const pages = [d];
  let count = d.length / PAGE;
  const add = (page: Buffer) => {
    pages.push(page);
    return ++count;
  };
  const offset = root === 1 ? 100 : 0;
  const leaf = Buffer.from(d.subarray((root - 1) * PAGE, root * PAGE));
  if (offset) {
    // Page 1 starts with the file header: a normal page has its own at 0.
    const end = 108 + 2 * leaf.readUInt16BE(103);
    const header = Buffer.from(leaf.subarray(100, end));
    leaf.fill(0, 0, end);
    header.copy(leaf);
  }
  let child = add(leaf);
  for (let i = 1; i < levels; i++) child = add(interiorPage(child, 500));
  const top = interiorPage(child, 400, offset);
  if (offset) d.copy(top, 0, 0, 100);
  top.copy(d, (root - 1) * PAGE);
  d.writeUInt32BE(count, 28);
  return Buffer.concat(pages);
}

// Makes the last cell of the only row of `root` claim `size` bytes.
function forgeCell(d: Buffer, root: number, size: number): void {
  const base = (root - 1) * PAGE;
  const at = base + d.readUInt16BE(base + 8);
  const [payload, payloadBytes] = readVarint(d, at);
  const [, rowidBytes] = readVarint(d, at + payloadBytes);
  const header = at + payloadBytes + rowidBytes;
  const [headerLength, headerLengthBytes] = readVarint(d, header);
  let typeAt = header + headerLengthBytes;
  let [type, typeBytes] = readVarint(d, typeAt);
  while (typeAt + typeBytes < header + headerLength) {
    typeAt += typeBytes;
    [type, typeBytes] = readVarint(d, typeAt);
  }
  const min = Math.floor(((PAGE - 12) * 32) / 255) - 23;
  const spill = min + ((payload - min) % (PAGE - 4));
  const local = spill <= PAGE - 35 ? spill : min;
  // The same remainder keeps the same part of the row in the page.
  const claimed = payload + Math.floor((size - payload) / (PAGE - 4)) * (PAGE - 4);
  writeVarint(d, at, claimed, payloadBytes);
  writeVarint(d, typeAt, type + 2 * (claimed - payload), typeBytes);
  const overflow = d.readUInt32BE(header + local);
  d.writeUInt32BE(overflow, (overflow - 1) * PAGE);
}

export function buildHostileDivingLog(kind: HostileKind, cellSize = 130_000_000): string {
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), "divinglog-hostile-")), `${kind}.sqlite`);
  const db = new Database(file);
  db.pragma(`page_size = ${PAGE}`);
  if (isFtsKind(kind)) db.exec("CREATE VIRTUAL TABLE ft USING fts5(a); INSERT INTO ft (a) VALUES ('hola')");
  for (const table of Object.keys(TABLES)) db.exec(ddl(table, kind));
  if (kind === "generated") db.exec("INSERT INTO Country (ID) VALUES (1)");
  db.exec("INSERT INTO Tank (LogID, SortOrd) VALUES (1, 1)");
  db.prepare("INSERT INTO Logbook (ID, Profile) VALUES (1, ?)").run("0".repeat(kind === "cell" ? 3_000_000 : 1_000_000));
  const roots = new Map(
    db.prepare("SELECT name, rootpage FROM sqlite_schema").raw().all().map((row) => row as [string, number]),
  );
  db.close();

  const bytes = readFileSync(file);
  if (kind === "tank") writeFileSync(file, repeatPages(bytes, roots.get("Tank")!, 10));
  if (kind === "overflow") writeFileSync(file, repeatPages(bytes, roots.get("Logbook")!, 2));
  if (kind === "schema") writeFileSync(file, repeatPages(bytes, 1, 10));
  if (kind === "cell") {
    forgeCell(bytes, roots.get("Logbook")!, cellSize);
    writeFileSync(file, bytes);
  }
  return file;
}
