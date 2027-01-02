// @vitest-environment node
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll, afterEach } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { A, B, dbCalls, fakeServiceDb, fakeServicePrisma } from "./helpers/fake-service-db";
import { writeLogbook, type Logbook } from "./helpers/logbook-file";
import { buildHostileDivingLog, FTS_KINDS } from "./helpers/hostile-divinglog";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", () => ({ auth: vi.fn(async () => ({ user: { id: "user-a" } })) }));
vi.mock("@/lib/action-auth", () => ({ requireUser: vi.fn(async () => "user-a") }));
vi.mock("@/lib/geocode-items", () => ({ geocodeDiveSite: vi.fn(async () => {}) }));
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./helpers/fake-service-db")).fakeServicePrisma }));
// Hostile files run until they are killed: a shorter wait than the real one.
vi.mock("@/lib/divinglog-reader", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/divinglog-reader")>();
  return { ...original, readDivingLogFile: (file: string) => original.readDivingLogFile(file, { timeoutMs: 2500 }) };
});
vi.mock("@/lib/oauth/verify", () => ({ verifyImportToken: vi.fn() }));

import { bulkImportDivingLog } from "@/actions/dive-import";
import { POST } from "@/app/api/dives/sync/route";
import { convertDivingLog, parseDivingLogDatabase } from "@/lib/divinglog-parser";
import { readDivingLogFile } from "@/lib/divinglog-reader";
import { geocodeDiveSite } from "@/lib/geocode-items";
import { verifyImportToken } from "@/lib/oauth/verify";
import { divingLogImportPayloadSchema } from "@/lib/schemas";
import { deleteDiveCertification } from "@/lib/services/dive-certifications";
import { deleteDiveSite } from "@/lib/services/dive-sites";
import { deleteDiveLog } from "@/lib/services/dives";
import { SYNC_LIMITS, SyncRevokedError, readSyncFile, syncDivingLog } from "@/lib/services/dive-sync";
import { deleteTrip } from "@/lib/services/trips";
import type { Actor } from "@/lib/services/actor";

const DEVICE = { userId: A, grantId: "grant-a" };
const WEB: Actor = { kind: "web", userId: A };
const none = { dives: 0, sites: 0, certifications: 0, trips: 0 };
const nothing = { imported: none, existing: none, pending: none, deferred: none, discarded: none };

let dir: string;
let files = 0;
beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "dive-sync-test-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const fileOf = (logbook: Logbook) => writeLogbook(dir, logbook, `${++files}.sqlite`);
const sync = async (logbook: Logbook, device = DEVICE) =>
  syncDivingLog(device, await readSyncFile(await convertDivingLog(await readDivingLogFile(fileOf(logbook)))));
const importFromWeb = async (logbook: Logbook) => {
  const raw = await parseDivingLogDatabase(fileOf(logbook));
  return bulkImportDivingLog(divingLogImportPayloadSchema.parse({ ...raw, logs: raw.entries }));
};
const items = () => fakeServiceDb.rows("diveImportItem");
const dive = (externalId: string) => fakeServiceDb.rows("diveLog").find((row) => row.externalId === externalId);

const reset = (seed: Parameters<typeof fakeServiceDb.reset>[0] = {}) =>
  fakeServiceDb.reset({
    user: [{ id: A }, { id: B }],
    agentGrant: [{ id: "grant-a", userId: A }, { id: "grant-b", userId: B }],
    ...seed,
  });

const LOGBOOK: Logbook = {
  sites: [
    { id: "s1", name: "Cala del Moro - Cabo de Palos", country: "Spain" },
    { id: "s2", name: "Piles 2" },
    { id: "s3", name: "Sitio sin inmersiones" },
  ],
  certifications: [{ id: "c1", agency: "PADI", level: "Rescue Diver" }],
  dives: [
    { id: "d2", at: "2025-05-02 10:00", site: "s2", samples: 40, notes: "Segunda" },
    { id: "d1", at: "2025-05-01 10:00", site: "s1", samples: 30, depth: 22.4 },
    { id: "d3", at: "2025-05-03 09:15" },
  ],
};

beforeEach(() => {
  reset();
  vi.mocked(geocodeDiveSite).mockClear();
});

describe("what goes in", () => {
  it("is the same as importing it from the web (CA4)", async () => {
    const stored = () => {
      const strip = (rows: Record<string, unknown>[], ...drop: string[]) =>
        rows
          .map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => key !== "id" && !drop.includes(key))))
          .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
      const name = (id: unknown) => fakeServiceDb.rows("diveSite").find((site) => site.id === id)?.name ?? null;
      const external = (id: unknown) => fakeServiceDb.rows("diveLog").find((row) => row.id === id)?.externalId;
      return structuredClone({
        sites: strip(fakeServiceDb.rows("diveSite"), "diveAreaId"),
        areas: strip(fakeServiceDb.rows("diveArea")),
        dives: strip(fakeServiceDb.rows("diveLog").map((row) => ({ ...row, site: name(row.diveSiteId) })), "diveSiteId"),
        certifications: strip(fakeServiceDb.rows("diveCertification")),
        samples: strip(fakeServiceDb.rows("diveProfileSample").map((row) => ({ ...row, dive: external(row.diveLogId) })), "diveLogId"),
      });
    };
    const result = await sync(LOGBOOK);
    expect(result).toEqual({ ...nothing, imported: { dives: 3, sites: 3, certifications: 1, trips: 0 } });
    const fromDevice = stored();
    expect(fromDevice.samples).toHaveLength(70);
    reset();
    await importFromWeb(LOGBOOK);
    expect(fromDevice).toEqual(stored());
  });

  it("takes the lock before reading, renumbers, geocodes afterwards and leaves one entry in the register", async () => {
    await sync(LOGBOOK);
    expect(dbCalls[0]).toContain("pg_advisory_xact_lock");
    expect(dbCalls.join()).not.toContain("FOR UPDATE");
    expect(["d1", "d2", "d3"].map((id) => dive(id)?.diveNumber)).toEqual([1, 2, 3]);
    expect(geocodeDiveSite).toHaveBeenCalledTimes(3);
    expect(fakeServiceDb.rows("agentAuditEntry")).toEqual([
      expect.objectContaining({
        userId: A,
        grantId: "grant-a",
        action: "CREATED",
        entityType: "Dive sync",
        changes: { "imported.dives": [null, 3], "imported.sites": [null, 3], "imported.certifications": [null, 1] },
      }),
    ]);
  });

  it("is nothing the second time (CA5), and what was edited stays (CA6)", async () => {
    await sync(LOGBOOK);
    Object.assign(dive("d1")!, { notes: "Editada aquí", depthMax: 12 });
    const before = fakeServiceDb.dump();
    expect(await sync({ ...LOGBOOK, dives: LOGBOOK.dives!.map((d) => ({ ...d, notes: "Otra", samples: 5 })) })).toEqual({
      ...nothing,
      existing: { dives: 3, sites: 3, certifications: 1, trips: 0 },
    });
    expect(fakeServiceDb.dump()).toEqual(before);
  });

  it("rounds the seconds of a profile whose interval has decimals, also from the web", async () => {
    const logbook: Logbook = { dives: [{ id: "d1", at: "2025-05-01 10:00", samples: 4, interval: 2.5 }] };
    const seconds = () => fakeServiceDb.rows("diveProfileSample").map((row) => row.seconds);
    expect((await sync(logbook)).imported.dives).toBe(1);
    expect(seconds()).toEqual([3, 5, 8, 10]);
    reset();
    await importFromWeb(logbook);
    expect(seconds()).toEqual([3, 5, 8, 10]);
  });

  it("counts a row that comes twice in the file once", async () => {
    const result = await sync({ dives: [{ id: "d", at: "2025-01-01 10:00" }, { id: "d", at: "2025-01-02 10:00" }] });
    expect(result.imported.dives).toBe(1);
  });

  it("doesn't look at the data of another user, nor touches it", async () => {
    reset({
      diveSite: [{ id: "site-b", userId: B, name: "Cala del Moro", country: null }],
      diveLog: [{ id: "dive-b", userId: B, date: new Date("2025-05-01T10:00:00") }],
      diveCertification: [{ id: "cert-b", userId: B, agency: "PADI", level: "Rescue Diver" }],
      diveImportItem: [{ userId: B, kind: "DIVE", externalId: "d2", status: "DISCARDED" }],
    });
    expect((await sync(LOGBOOK)).imported).toEqual({ dives: 3, sites: 3, certifications: 1, trips: 0 });
    expect(fakeServiceDb.rows("diveSite").find((row) => row.id === "site-b")?.externalId).toBeNull();
  });
});

describe("what waits for the user", () => {
  it("a site with the name of one typed by hand: the dive goes in without it (CA7)", async () => {
    reset({ diveSite: [{ id: "mine", userId: A, name: "Cala del Moro", country: "ES" }, { id: "piles1", userId: A, name: "Piles 1", country: null }] });
    const result = await sync(LOGBOOK);
    expect(result.pending).toEqual({ ...none, sites: 1 });
    expect(result.imported).toEqual({ dives: 3, sites: 2, certifications: 1, trips: 0 });
    expect(dive("d1")?.diveSiteId).toBeNull();
    expect(dive("d2")?.diveSiteId).not.toBeNull();
    expect(items()).toEqual([
      expect.objectContaining({ userId: A, kind: "SITE", externalId: "s1", targetId: "mine", status: "PENDING", diveExternalIds: ["d1"] }),
    ]);
  });

  it("no site when two by hand look like it, or the country is another", async () => {
    reset({ diveSite: [{ id: "x", userId: A, name: "Cala del Moro", country: null }, { id: "y", userId: A, name: "Cala del Moro", country: null }] });
    expect((await sync(LOGBOOK)).pending).toEqual(none);
    reset({ diveSite: [{ id: "x", userId: A, name: "Cala del Moro", country: "FR" }] });
    expect((await sync(LOGBOOK)).pending).toEqual(none);
  });

  it("a dive at the same time as one typed by hand, and a certification like one (CA8)", async () => {
    reset({
      diveLog: [{ id: "mine", userId: A, date: new Date("2025-05-01T10:00:00") }],
      diveCertification: [{ id: "cert", userId: A, agency: "padi", level: "Rescue  diver" }],
    });
    const result = await sync(LOGBOOK);
    expect(result.pending).toEqual({ ...none, dives: 1, certifications: 1 });
    expect(result.imported).toEqual({ dives: 2, sites: 3, certifications: 0, trips: 0 });
    expect(items().find((item) => item.kind === "DIVE")).toMatchObject({
      externalId: "d1",
      targetId: "mine",
      samples: 30,
      payload: { dive: { externalId: "d1", depthMax: "22.4" }, profile: { samples: 30 }, trip: null },
    });
    // Again: still waiting, and nothing new.
    const entries = fakeServiceDb.rows("agentAuditEntry").length;
    const again = await sync(LOGBOOK);
    expect(again.pending).toEqual({ ...none, dives: 1, certifications: 1 });
    expect(again.imported).toEqual(none);
    expect(items()).toHaveLength(2);
    expect(fakeServiceDb.rows("agentAuditEntry")).toHaveLength(entries);
  });

  it("the trip of a new dive, and only that one; a later dive joins the wait (CA9, CA15)", async () => {
    const trips = [
      { id: "t1", name: "Mar Rojo", start: "2025-06-01", end: "2025-06-08" },
      { id: "t2", name: "Sin inmersiones", start: "2025-07-01", end: "2025-07-08" },
    ];
    const first = { id: "d1", at: "2025-06-02 10:00", trip: "t1" };
    expect((await sync({ trips, dives: [first] })).pending).toEqual({ ...none, trips: 1 });
    expect(dive("d1")?.tripId).toBeNull();
    expect(fakeServiceDb.rows("trip")).toHaveLength(0);
    await sync({ trips, dives: [first, { id: "d2", at: "2025-06-03 10:00", trip: "t1" }] });
    expect(items()).toEqual([expect.objectContaining({ kind: "TRIP", externalId: "t1", targetId: null, diveExternalIds: ["d1", "d2"] })]);
  });
});

describe("what was deleted doesn't come back (CA10)", () => {
  const full: Logbook = {
    ...LOGBOOK,
    trips: [{ id: "t1", name: "Viaje", start: "2025-05-01", end: "2025-05-04" }],
    dives: LOGBOOK.dives!.map((d) => ({ ...d, trip: "t1" })),
  };
  const idOf = (table: "diveLog" | "diveSite" | "diveCertification" | "trip", externalId: string) =>
    fakeServiceDb.rows(table).find((row) => row.externalId === externalId)!.id as string;

  it("nor is proposed, but the web import does recover it", async () => {
    await importFromWeb(full);
    await deleteDiveLog(WEB, idOf("diveLog", "d1"));
    await deleteDiveSite(WEB, idOf("diveSite", "s2"));
    await deleteDiveCertification(WEB, idOf("diveCertification", "c1"));
    await deleteTrip(WEB, idOf("trip", "t1"));
    expect(items()).toHaveLength(4);
    expect(items().every((item) => item.status === "DISCARDED" && item.userId === A)).toBe(true);

    const result = await sync({ ...full, dives: [...full.dives!, { id: "d4", at: "2025-05-04 10:00", trip: "t1", site: "s2" }] });
    expect(result).toEqual({
      ...nothing,
      imported: { ...none, dives: 1 },
      existing: { ...none, dives: 2, sites: 2 },
      discarded: { dives: 1, sites: 1, certifications: 1, trips: 1 },
    });
    expect(dive("d4")).toMatchObject({ tripId: null, diveSiteId: null });

    await importFromWeb(full);
    expect(dive("d1")).toBeDefined();
    expect((await sync(full)).existing).toEqual({ dives: 3, sites: 3, certifications: 1, trips: 1 });
  });

  it("notes nothing for what was typed by hand, nor when the deletion fails", async () => {
    reset({ diveLog: [{ id: "mine", userId: A }, { id: "theirs", userId: B, externalId: "x" }] });
    await deleteDiveLog(WEB, "mine");
    await expect(deleteDiveLog(WEB, "theirs")).rejects.toThrow("Dive not found");
    expect(items()).toHaveLength(0);
  });
});

describe("limits", () => {
  const original = { ...SYNC_LIMITS };
  afterEach(() => {
    Object.assign(SYNC_LIMITS, original);
  });
  const unchanged = async (work: () => Promise<unknown>, limit: string) => {
    const before = fakeServiceDb.dump();
    await expect(work()).rejects.toMatchObject({ name: "SyncLimitError", limit });
    expect(fakeServiceDb.dump()).toEqual(before);
  };

  it.each([
    ["dives", { dives: 2 }],
    ["sites", { sites: 2 }],
    ["certifications", { certifications: 0 }],
    ["samples", { samplesPerUser: 69 }],
  ])("over the %s one nothing goes in (CA11)", async (limit, change) => {
    Object.assign(SYNC_LIMITS, change);
    await unchanged(() => sync(LOGBOOK), limit);
  });

  it("stop comparing site names when the time runs out, and nothing goes in", async () => {
    reset({ diveSite: [{ id: "manual", userId: A, name: "Otro sitio" }] });
    SYNC_LIMITS.comparisonMs = -1;
    await unchanged(() => sync(LOGBOOK), "time");
  });

  it("only matter when the upload adds something", async () => {
    await sync(LOGBOOK);
    Object.assign(SYNC_LIMITS, { dives: 1, sites: 1, certifications: 0, samplesPerUser: 1, pending: 0 });
    expect((await sync(LOGBOOK)).imported).toEqual(none);
  });

  it("leave for the next upload the dives whose samples don't fit in this one", async () => {
    SYNC_LIMITS.samplesPerSync = 50;
    const first = await sync(LOGBOOK);
    expect(first.imported.dives).toBe(2);
    expect(first.deferred).toEqual({ ...none, dives: 1 });
    expect(dive("d1")).toBeUndefined();
    const second = await sync(LOGBOOK);
    expect(second.imported.dives).toBe(1);
    expect(second.deferred).toEqual(none);
    expect(fakeServiceDb.rows("diveProfileSample")).toHaveLength(70);
  });

  it("leave for later the repeated dives and certifications that don't fit among the pending", async () => {
    SYNC_LIMITS.pending = 2;
    const at = (n: number) => `2025-05-0${n} 10:00`;
    reset({
      diveLog: [1, 2, 3].map((n) => ({ id: `m${n}`, userId: A, date: new Date(`2025-05-0${n}T10:00:00`) })),
      diveCertification: [{ id: "cert", userId: A, agency: "PADI", level: "Rescue Diver" }],
    });
    const logbook: Logbook = { certifications: LOGBOOK.certifications, dives: [1, 2, 3, 4].map((n) => ({ id: `d${n}`, at: at(n) })) };
    const result = await sync(logbook);
    expect(result.pending).toEqual({ ...none, dives: 1, certifications: 1 });
    expect(result.deferred).toEqual({ ...none, dives: 2 });
    expect(result.imported.dives).toBe(1);
    // Room again, as after resolving them.
    items().forEach((item) => Object.assign(item, { status: "DISCARDED" }));
    expect((await sync(logbook)).pending.dives).toBe(2);
  });

  it("are an error for the trips and sites that don't fit among the pending", async () => {
    SYNC_LIMITS.pending = 1;
    const trips = [1, 2].map((n) => ({ id: `t${n}`, name: `Viaje ${n}`, start: "2025-05-01", end: "2025-05-02" }));
    await unchanged(() => sync({ trips, dives: trips.map((t, i) => ({ id: `d${i}`, at: `2025-05-01 1${i}:00`, trip: t.id })) }), "pending");
  });
});

it.each([
  ["revoked", { revokedAt: new Date() }],
  ["of a user no longer approved", { user: { status: "DENIED" } }],
])("undoes everything when the connection is %s meanwhile", async (_name, change) => {
  Object.assign(fakeServiceDb.rows("agentGrant")[0], change);
  const before = fakeServiceDb.dump();
  await expect(sync(LOGBOOK)).rejects.toBeInstanceOf(SyncRevokedError);
  expect(fakeServiceDb.dump()).toEqual(before);
  expect(geocodeDiveSite).not.toHaveBeenCalled();
});

describe("POST /api/dives/sync", () => {
  const ISSUER = "https://trips.example.com";
  let users = 0;
  const upload = (body: BodyInit | null, headers: Record<string, string> = {}, url = `${ISSUER}/api/dives/sync`) =>
    POST(
      new Request(url, {
        method: "POST",
        headers: { authorization: "Bearer tpat_x", "content-type": "application/octet-stream", ...headers },
        body,
        duplex: "half",
      } as RequestInit),
    );
  const leftovers = () => readdirSync(os.tmpdir()).filter((name) => name.startsWith("divinglog-sync-"));

  beforeEach(() => {
    vi.stubEnv("AUTH_URL", ISSUER);
    // The limit per user lives in the module: each test, its own user.
    const userId = `user-${++users}`;
    reset({ user: [{ id: userId }], agentGrant: [{ id: "g", userId }] });
    vi.mocked(verifyImportToken).mockResolvedValue({ userId, grantId: "g" });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    expect(leftovers()).toEqual([]);
  });
  const good = () => readFileSync(fileOf(LOGBOOK));

  it("imports the file and says how much of each thing", async () => {
    const res = await upload(good());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ ...nothing, imported: { dives: 3, sites: 3, certifications: 1, trips: 0 } });
  });

  it("asks for a token, in the header and not in the address, and refuses other origins", async () => {
    vi.mocked(verifyImportToken).mockResolvedValue(null);
    const res = await upload(good());
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("Bearer");
    expect((await upload(good(), { authorization: "" })).status).toBe(401);
    expect((await upload(good(), {}, `${ISSUER}/api/dives/sync?access_token=tpat_x`)).status).toBe(400);
    expect((await upload(good(), { origin: "https://evil.example" })).status).toBe(403);
    vi.stubEnv("AUTH_URL", "");
    expect((await upload(good())).status).toBe(503);
  });

  it.each(["tank", "overflow", "schema", "cell", "view", "virtual", "generated", ...FTS_KINDS] as const)(
    "rejects a hostile file: %s (CA17)",
    async (kind) => {
      const hostile = buildHostileDivingLog(kind);
      try {
        const res = await upload(readFileSync(hostile));
        expect(res.status).toBe(400);
        // The forged cell is never asked for, and without it nothing is left.
        expect(await res.json()).toEqual({ error: kind === "cell" ? "empty_payload" : "unrecognized_file" });
      } finally {
        rmSync(path.dirname(hostile), { recursive: true, force: true });
      }
    },
    20_000,
  );

  it("rejects what isn't a logbook, an empty one and nothing at all (CA11)", async () => {
    const before = fakeServiceDb.dump();
    const error = async (res: Response) => [res.status, (await res.json()).error];
    expect(await error(await upload("no es un SQLite"))).toEqual([400, "unrecognized_file"]);
    expect(await error(await upload(""))).toEqual([400, "empty_file"]);
    expect(await error(await upload(readFileSync(fileOf({}))))).toEqual([400, "empty_payload"]);
    expect(await error(await upload(good(), { "content-type": "multipart/form-data" }))).toEqual([415, "unsupported_media_type"]);
    expect(await error(await upload("x", { "content-length": String(50 * 1024 * 1024 + 1) }))).toEqual([413, "file_too_large"]);
    expect(fakeServiceDb.dump()).toEqual(before);
  });

  it("stops a file over 50 MB that doesn't say its size", async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const endless = new ReadableStream({
      pull(controller) {
        sent++;
        controller.enqueue(chunk);
      },
    });
    const res = await upload(endless);
    expect(res.status).toBe(413);
    expect(sent).toBeLessThan(60);
  });

  it("says which limit was exceeded", async () => {
    const { dives } = SYNC_LIMITS;
    SYNC_LIMITS.dives = 1;
    try {
      const res = await upload(good());
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "limit_exceeded", limit: "dives" });
    } finally {
      SYNC_LIMITS.dives = dives;
    }
  });

  it("frees the turn when comparing site names takes too long", async () => {
    const { comparisonMs } = SYNC_LIMITS;
    const [{ id: userId }] = fakeServiceDb.rows("user");
    reset({
      user: [{ id: userId }],
      agentGrant: [{ id: "g", userId }],
      diveSite: [{ id: "manual", userId, name: "Otro sitio" }],
    });
    SYNC_LIMITS.comparisonMs = -1;
    try {
      const res = await upload(good());
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "limit_exceeded", limit: "time" });
    } finally {
      SYNC_LIMITS.comparisonMs = comparisonMs;
    }
    expect((await upload(good())).status).toBe(200);
  });

  it("does one at a time, and frees the turn afterwards", async () => {
    const body = good();
    const [first, second] = await Promise.all([upload(body), upload(body)]);
    expect([first.status, second.status].sort()).toEqual([200, 429]);
    const rejected = first.status === 429 ? first : second;
    expect(rejected.headers.get("retry-after")).toBe("30");
    expect((await upload(body)).status).toBe(200);
  });

  it("lets each user upload 12 an hour, whatever the connection", async () => {
    for (let i = 0; i < 12; i++) expect((await upload("")).status).toBe(400);
    const res = await upload("");
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(3000);
  });

  it("writes nothing of the logbook nor of the token in the logs (CA13)", async () => {
    const spies = (["log", "warn", "error", "info"] as const).map((method) => vi.spyOn(console, method).mockImplementation(() => {}));
    const create = vi.spyOn(fakeServicePrisma.diveCertification, "createMany").mockRejectedValue(new Error("Rescue Diver tpat_x"));
    try {
      const res = await upload(good());
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: "server_error" });
      expect(spies.flatMap((spy) => spy.mock.calls)).toEqual([["[dives/sync] server_error", "Error"]]);
    } finally {
      create.mockRestore();
      spies.forEach((spy) => spy.mockRestore());
    }
  });
});
