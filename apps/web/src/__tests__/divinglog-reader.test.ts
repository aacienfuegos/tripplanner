// @vitest-environment node
import { describe, it, expect, afterAll } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { DivingLogBusyError, DivingLogFileError, readDivingLogFile } from "@/lib/divinglog-reader";
import { parseDivingLogDatabase } from "@/lib/divinglog-parser";
import { divingLogImportPayloadSchema } from "@/lib/schemas";
import { buildDivingLogFixture } from "./helpers/divinglog-fixture";
import { buildHostileDivingLog, type HostileKind } from "./helpers/hostile-divinglog";

const WORKER = path.join(process.cwd(), "workers", "divinglog-reader.mjs");
const made: string[] = [];
const keep = (file: string) => {
  made.push(path.dirname(file));
  return file;
};
const fixture = keep(buildDivingLogFixture());

afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

// The reader processes of this test that are still there.
function readersOf(file: string): string[] {
  return readdirSync("/proc").filter((pid) => {
    if (!/^\d+$/.test(pid)) return false;
    try {
      return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(file);
    } catch {
      return false;
    }
  });
}

describe("reading a hostile file (CA17)", () => {
  it.each<HostileKind>(["tank", "overflow", "schema", "view", "virtual", "generated"])(
    "%s: rejected, with the event loop free and no process left",
    async (kind) => {
      const file = keep(buildHostileDivingLog(kind));
      let longestPause = 0;
      let last = performance.now();
      const beat = setInterval(() => {
        longestPause = Math.max(longestPause, performance.now() - last);
        last = performance.now();
      }, 10);

      await expect(readDivingLogFile(file, { timeoutMs: 1500 })).rejects.toThrow(DivingLogFileError);
      clearInterval(beat);

      expect(longestPause).toBeLessThan(750);
      expect(readersOf(file)).toEqual([]);
    },
  );

  it("tank and schema stop only because their time is up", async () => {
    for (const kind of ["tank", "schema"] as const) {
      const file = keep(buildHostileDivingLog(kind));
      await expect(readDivingLogFile(file, { timeoutMs: 700 })).rejects.toThrow("time");
    }
  });

  // Condition 1 of round 2: SQLite never reads what the cell claims.
  it("a cell that claims 130 MB comes back empty without being read", async () => {
    const file = keep(buildHostileDivingLog("cell"));
    const tables = await readDivingLogFile(file, { timeoutMs: 3000 });
    expect(tables.Logbook).toHaveLength(1);
    expect(tables.Logbook[0].Profile).toBeNull();

    // As much address space as an honest file needs, and not 130 MB more.
    const peak = (target: string) => {
      const code = `process.argv[2] = ${JSON.stringify(target)};
        const { writeSync } = await import("node:fs");
        process.on("exit", () => writeSync(2, String(process.resourceUsage().maxRSS)));
        await import(${JSON.stringify(WORKER)});`;
      const run = spawnSync(process.execPath, ["--input-type=module", "-e", code, "x"], { encoding: "utf8" });
      expect(run.status).toBe(0);
      return Number(run.stderr) / 1024;
    };
    expect(peak(file) - peak(fixture)).toBeLessThan(40);
  });
});

describe("the reader process", () => {
  it("gets no environment and no shell: the path is one argument", async () => {
    const source = readFileSync(path.join(process.cwd(), "src/lib/divinglog-reader.ts"), "utf8");
    expect(source).toMatch(/env: \{\}/);
    expect(source).not.toMatch(/shell:|exec\(/);
    await expect(readDivingLogFile(`${fixture}; echo x`)).rejects.toThrow(DivingLogFileError);
  });

  it("fails without a word when it can't read the file", async () => {
    const child = spawn(process.execPath, [WORKER, "/nonexistent"], { env: {} as NodeJS.ProcessEnv });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const code = await new Promise((resolve) => child.on("close", resolve));
    expect({ code, output }).toEqual({ code: 1, output: "" });
  });

  it("reads one file at a time, five more wait and the next is told to come back", async () => {
    const reads = Array.from({ length: 7 }, () => readDivingLogFile(fixture));
    const results = await Promise.allSettled(reads);
    expect(results.map((r) => r.status)).toEqual([...Array(6).fill("fulfilled"), "rejected"]);
    expect((results[6] as PromiseRejectedResult).reason).toBeInstanceOf(DivingLogBusyError);
    await expect(readDivingLogFile(fixture)).resolves.toBeDefined();
  });
});

describe("the lengths of the texts", () => {
  it("cuts names and notes, and drops a row whose externalId is too long", async () => {
    const file = keep(buildDivingLogFixture());
    const db = new Database(file);
    db.prepare("UPDATE Place SET Place = ?, Comments = ? WHERE ID = 1").run("n".repeat(5000), "c".repeat(20_000));
    db.prepare("UPDATE Place SET UUID = ? WHERE ID = 2").run("u".repeat(201));
    db.prepare("UPDATE Logbook SET Comments = ?, Buddy = ? WHERE ID = 2").run("d".repeat(20_000), "\u{1F420}".repeat(150) + "\0");
    db.prepare("UPDATE Logbook SET Divedate = 'never' WHERE ID = 3").run();
    db.close();

    const result = await parseDivingLogDatabase(file);
    const site = result.sites.find((s) => s.name.startsWith("n"));
    expect(site?.name).toHaveLength(200);
    expect(site?.notes).toHaveLength(10_000);
    expect(result.sites).toHaveLength(3);
    expect(result.entries).toHaveLength(4);
    const dive = result.entries.find((e) => e.depthMax === "22");
    expect(dive?.notes?.length).toBeLessThanOrEqual(10_000);
    expect(dive?.notes).toContain("1 botella adicional no importada");
    expect(dive?.buddyName).toBe("\u{1F420}".repeat(100));

    const { entries, ...rest } = result;
    expect(divingLogImportPayloadSchema.safeParse({ ...rest, logs: entries }).success).toBe(true);
  });

  // Condition 2 of round 2: the web import gets these back from the browser.
  it("the schema of the web import has the same limits", () => {
    const empty = { sites: [], logs: [], certifications: [], trips: [] };
    const site = { externalId: "a", name: "Cala" };
    const cert = { externalId: "a", agency: "PADI", level: "OW" };
    const trip = { externalId: "a", name: "Viaje", startDate: "2026-01-01", endDate: "2026-01-02" };
    const log = {
      externalId: "a", date: "2026-01-01", depthMax: "10", bottomTime: "10", diveSiteExternalId: null, tripExternalId: null,
    };
    const long = "x".repeat(201);
    const ok = (payload: object) => divingLogImportPayloadSchema.safeParse({ ...empty, ...payload }).success;
    expect(ok({ sites: [site], logs: [log], certifications: [cert], trips: [trip] })).toBe(true);

    for (const field of ["externalId", "name", "region", "address", "diveAreaId"]) expect(ok({ sites: [{ ...site, [field]: long }] })).toBe(false);
    for (const field of ["externalId", "agency", "level", "certNumber", "issueDate", "instructorName"]) {
      expect(ok({ certifications: [{ ...cert, [field]: long }] })).toBe(false);
    }
    for (const field of ["externalId", "name", "startDate", "endDate"]) expect(ok({ trips: [{ ...trip, [field]: long }] })).toBe(false);
    for (const field of [
      "externalId", "date", "time", "depthMax", "bottomTime", "surfaceInterval", "o2Percentage", "heliumPercentage", "pressureStart",
      "pressureEnd", "waterTemp", "airTemp", "visibility", "diveType", "buddyName", "suitType", "weight", "visibilityHorizontal",
      "divemaster", "boat", "decoRequired", "safetyStopMinutes", "minPpo2", "maxPpo2", "cnsPercent", "diveSiteExternalId", "tripExternalId",
    ]) {
      expect(ok({ logs: [{ ...log, [field]: long }] }), field).toBe(false);
    }
    for (const [key, row] of [["sites", site], ["logs", log], ["certifications", cert]] as const) {
      expect(ok({ [key]: [{ ...row, notes: "x".repeat(10_000) }] })).toBe(true);
      expect(ok({ [key]: [{ ...row, notes: "x".repeat(10_001) }] })).toBe(false);
    }
  });
});
