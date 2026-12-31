import { mkdirSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { TABLES } from "../../../workers/divinglog-tables.mjs";

// A Diving Log file with the rows a test needs, all invented and with fixed
// ids, so the same logbook can be uploaded again or with one more dive. Also for
// the e2e, which upload it for real.

type Site = { readonly id: string; readonly name: string; readonly country?: string };
type Trip = { readonly id: string; readonly name: string; readonly start: string; readonly end: string };
type Certification = { readonly id: string; readonly agency: string; readonly level: string };
type Dive = {
  readonly id: string;
  // "YYYY-MM-DD HH:MM"
  readonly at: string;
  readonly depth?: number;
  readonly site?: string;
  readonly trip?: string;
  readonly samples?: number;
  // Seconds between samples, 10 by default.
  readonly interval?: number;
  readonly notes?: string;
};
export type Logbook = {
  readonly sites?: readonly Site[];
  readonly trips?: readonly Trip[];
  readonly certifications?: readonly Certification[];
  readonly dives?: readonly Dive[];
};

// 12 characters per sample, 5 of them the centimetres.
export const profileText = (samples: number) =>
  Array.from({ length: samples }, (_, i) => `${String(500 + (i % 1000)).padStart(5, "0")}0000000`).join("");

export function writeLogbook(dir: string, logbook: Logbook, name = "logbook.sqlite"): string {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  const db = new Database(file);
  for (const [table, columns] of Object.entries(TABLES)) {
    const defs = Object.entries(columns).map(([column, type]) => `"${column}" ${type === "number" ? "REAL" : "TEXT"}`);
    db.exec(`CREATE TABLE "${table}" (${defs.join(", ")})`);
  }
  const insert = (table: string, row: Record<string, string | number | null>) => {
    const columns = Object.keys(row);
    db.prepare(
      `INSERT INTO "${table}" (${columns.map((c) => `"${c}"`).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
    ).run(...Object.values(row));
  };
  const { sites = [], trips = [], certifications = [], dives = [] } = logbook;
  const numberOf = (rows: readonly { id: string }[], id: string | undefined) => {
    const index = rows.findIndex((row) => row.id === id);
    return index === -1 ? null : index + 1;
  };
  db.transaction(() => {
    const countries = [...new Set(sites.flatMap((site) => site.country ?? []))];
    countries.forEach((country, i) => insert("Country", { ID: i + 1, Country: country }));
    sites.forEach((site, i) =>
      insert("Place", {
        ID: i + 1,
        UUID: site.id,
        Place: site.name,
        CountryID: site.country ? countries.indexOf(site.country) + 1 : null,
      }),
    );
    trips.forEach((trip, i) =>
      insert("Trip", { ID: i + 1, UUID: trip.id, TripName: trip.name, StartDate: trip.start, EndDate: trip.end }),
    );
    certifications.forEach((c, i) => insert("Brevets", { ID: i + 1, UUID: c.id, Org: c.agency, Brevet: c.level }));
    dives.forEach((dive, i) => {
      const [date, time] = dive.at.split(" ");
      insert("Logbook", {
        ID: i + 1,
        UUID: dive.id,
        Divedate: date,
        Entrytime: time,
        Depth: dive.depth ?? 18,
        Divetime: 45,
        PlaceID: numberOf(sites, dive.site),
        TripID: numberOf(trips, dive.trip),
        Comments: dive.notes ?? null,
        Profile: dive.samples ? profileText(dive.samples) : null,
        ProfileInt: dive.samples ? (dive.interval ?? 10) : null,
      });
    });
  })();
  db.close();
  return file;
}
