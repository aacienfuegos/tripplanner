// What the reader asks of a Diving Log file: fixed tables and fixed columns,
// never anything the uploaded file declares about itself. Plain JavaScript
// because the child process runs it as it is; the server imports it too, so
// both sides agree on the order of the values.

/** @typedef {"text" | "number"} CellType */

/** @type {Readonly<Record<string, Readonly<Record<string, CellType>>>>} */
export const TABLES = {
  Country: { ID: "number", Country: "text" },
  Place: {
    ID: "number",
    CountryID: "number",
    Place: "text",
    Lat: "text",
    Lon: "text",
    MaxDepth: "number",
    Water: "number",
    Comments: "text",
    UUID: "text",
  },
  Brevets: {
    ID: "number",
    Brevet: "text",
    Org: "text",
    CertDate: "text",
    Number: "text",
    Instructor: "text",
    UUID: "text",
  },
  Tank: { LogID: "number", SortOrd: "number", PresS: "number", PresE: "number", O2: "number", He: "number" },
  City: { ID: "number", City: "text" },
  Divetype: { ID: "number", Typename: "text" },
  Trip: { ID: "number", TripName: "text", StartDate: "text", EndDate: "text", UUID: "text" },
  Logbook: {
    ID: "number",
    Divedate: "text",
    Entrytime: "text",
    Surfint: "text",
    Country: "text",
    Place: "text",
    PlaceID: "number",
    CityID: "number",
    Divetime: "number",
    Depth: "number",
    Buddy: "text",
    Comments: "text",
    Divetype: "text",
    Entry: "number",
    Airtemp: "number",
    Watertemp: "number",
    Visibility: "number",
    VisHor: "text",
    Weight: "number",
    Divesuit: "text",
    Rating: "number",
    UUID: "text",
    Divemaster: "text",
    Boat: "text",
    Deco: "number",
    Profile: "text",
    ProfileInt: "number",
    Profile2: "text",
    Profile4: "text",
    O2: "number",
    He: "number",
    PresS: "number",
    PresE: "number",
    DblTank: "number",
    TripID: "number",
    MinPPO2: "number",
    MaxPPO2: "number",
    CNS: "text",
  },
};

// No real logbook comes close: a lifetime of daily diving is a few thousand dives.
export const MAX_ROWS_PER_TABLE = 5000;

// A cell that says it is longer than this comes back as null, without SQLite
// reading it: its declared length is in the row header. A forged one can claim
// up to 1 GB, and better-sqlite3 is built without the memory accounting that
// `PRAGMA hard_heap_limit` needs.
export const MAX_CELL_BYTES = 1_000_000;

// 4000 samples of the widest profile channel (12 characters each).
export const MAX_CELL_CHARS = 48_000;

export const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
