// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";
import { A, B, dbCalls, fakeServiceDb } from "./helpers/fake-service-db";
import { profileText } from "./helpers/logbook-file";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/action-auth", () => ({ requireUser: vi.fn(async () => "user-a") }));
vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/geocode-items", () => ({ geocodeDiveSite: vi.fn(async () => {}) }));
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./helpers/fake-service-db")).fakeServicePrisma }));

import { resolveAllImportItems, resolveImportItem } from "@/actions/dive-import-items";
import { en, es } from "@/i18n";
import { requireUser } from "@/lib/action-auth";
import type { DivingLogRawResult } from "@/lib/divinglog-parser";
import { geocodeDiveSite } from "@/lib/geocode-items";
import { pendingImportCards } from "@/lib/pending-import-cards";
import { listPendingImports } from "@/lib/services/dive-import-items";
import { readSyncFile, syncDivingLog } from "@/lib/services/dive-sync";

const DEVICE = { userId: A, grantId: "grant-a" };
const ok = { ok: true };
const error = (code: string) => ({ ok: false, error: code });

type Raw = DivingLogRawResult;
const site = (externalId: string, name: string) => ({ externalId, name }) as Raw["sites"][number];
const certification = (externalId: string) => ({ externalId, agency: "PADI", level: "Rescue Diver" }) as Raw["certifications"][number];
const trip = (externalId: string) => ({ externalId, name: "Mar Rojo", startDate: "2025-06-01", endDate: "2025-06-08" });
const dive = (externalId: string, day: number, links: { site?: string; trip?: string; samples?: number } = {}) =>
  ({
    externalId,
    date: `2025-06-0${day}`,
    time: "10:00",
    depthMax: "22.4",
    bottomTime: "45",
    gasMix: "AIR",
    diveSiteExternalId: links.site ?? null,
    tripExternalId: links.trip ?? null,
    profile: links.samples
      ? { samples: links.samples, depth: profileText(links.samples), intervalSeconds: 10, temp: null, ndl: null }
      : null,
  }) as Raw["entries"][number];
const sync = async (raw: Partial<Raw>) =>
  syncDivingLog(DEVICE, await readSyncFile({ sites: [], entries: [], certifications: [], trips: [], ...raw }));

const reset = (seed: Parameters<typeof fakeServiceDb.reset>[0] = {}) =>
  fakeServiceDb.reset({
    user: [{ id: A }, { id: B }],
    agentGrant: [{ id: "grant-a", userId: A }, { id: "grant-b", userId: B }],
    ...seed,
  });
const rows = fakeServiceDb.rows;
const items = () => rows("diveImportItem");
const itemId = (externalId: string) => items().find((item) => item.externalId === externalId)!.id as string;
const diveRow = (externalId: string) => rows("diveLog").find((row) => row.externalId === externalId);
const ownTrip = (id: string, from: string, to: string, userId = A) => ({
  id,
  userId,
  name: `Viaje ${id}`,
  startDate: new Date(from),
  endDate: new Date(to),
});

beforeEach(() => {
  reset();
  vi.mocked(requireUser).mockResolvedValue(A);
  vi.mocked(geocodeDiveSite).mockClear();
});

describe("a site like one of the user's (CA7)", () => {
  const upload = { sites: [site("s1", "Cala del Moro")], entries: [dive("d1", 1, { site: "s1" })] };
  beforeEach(async () => {
    reset({ diveSite: [{ id: "mine", userId: A, name: "Cala del Moro", country: null, notes: "Mía" }] });
    await sync(upload);
  });

  it("is the same: the dives go to it, and later ones too (CA15)", async () => {
    expect(await resolveImportItem(itemId("s1"), "accept", null)).toEqual(ok);
    expect(dbCalls.at(-1)).toContain("pg_advisory_xact_lock");
    expect(rows("diveSite")).toEqual([expect.objectContaining({ id: "mine", externalId: "s1", notes: "Mía" })]);
    expect(diveRow("d1")?.diveSiteId).toBe("mine");
    expect(items()).toHaveLength(0);
    const again = await sync({ ...upload, entries: [...upload.entries, dive("d2", 2, { site: "s1" })] });
    expect(again.pending.sites).toBe(0);
    expect(diveRow("d2")?.diveSiteId).toBe("mine");
  });

  it("is another: it is created and the dives go to the new one", async () => {
    expect(await resolveImportItem(itemId("s1"), "reject", null)).toEqual(ok);
    expect(rows("diveSite")).toHaveLength(2);
    const created = rows("diveSite").find((row) => row.externalId === "s1")!;
    expect(diveRow("d1")?.diveSiteId).toBe(created.id);
    expect(geocodeDiveSite).toHaveBeenCalledExactlyOnceWith(created.id);
    expect((await sync(upload)).pending.sites).toBe(0);
  });

  it("doesn't move a dive that got another site meanwhile", async () => {
    diveRow("d1")!.diveSiteId = "other";
    await resolveImportItem(itemId("s1"), "accept", null);
    expect(diveRow("d1")?.diveSiteId).toBe("other");
  });

  it("only leaves adding it when the user's no longer exists", async () => {
    rows("diveSite").splice(0);
    const [card] = pendingImportCards(es, (await listPendingImports(A, 20)).items);
    expect(card).toMatchObject({ accept: null, reject: es.diveImportsAdd, question: es.diveImportsTargetGone });
    expect(await resolveImportItem(itemId("s1"), "accept", null)).toEqual(error("target_gone"));
    expect(items()[0].status).toBe("PENDING");
    expect(await resolveImportItem(itemId("s1"), "reject", null)).toEqual(ok);
  });

  it("is dropped, without a second one, if it was imported from the web meanwhile", async () => {
    rows("diveSite").push({ id: "web", userId: A, name: "Cala del Moro", country: null, externalId: "s1" });
    expect(await resolveImportItem(itemId("s1"), "reject", null)).toEqual(ok);
    expect(rows("diveSite")).toHaveLength(2);
    expect(diveRow("d1")?.diveSiteId).toBe("web");
    expect(items()).toHaveLength(0);
  });
});

describe("a dive and a certification the user already has (CA8)", () => {
  const upload = { entries: [dive("d1", 1, { samples: 30 })], certifications: [certification("c1")] };
  beforeEach(async () => {
    reset({
      diveLog: [{ id: "mine", userId: A, date: new Date("2025-06-01T10:00:00"), notes: "Mía", depthMax: 20, source: "MANUAL" }],
      diveCertification: [{ id: "cert", userId: A, agency: "PADI", level: "Rescue Diver", certNumber: "7" }],
    });
    await sync(upload);
  });

  it("are the same: one of each stays, as the user had it", async () => {
    expect(await resolveImportItem(itemId("d1"), "accept", null)).toEqual(ok);
    expect(await resolveImportItem(itemId("c1"), "accept", null)).toEqual(ok);
    expect(rows("diveLog")).toEqual([
      expect.objectContaining({ id: "mine", externalId: "d1", notes: "Mía", depthMax: 20, source: "MANUAL" }),
    ]);
    expect(rows("diveCertification")).toEqual([expect.objectContaining({ id: "cert", externalId: "c1", certNumber: "7" })]);
    expect(rows("diveProfileSample")).toHaveLength(0);
    expect((await sync(upload)).existing).toMatchObject({ dives: 1, certifications: 1 });
  });

  it("are others: they go in, the dive with its profile, and the logbook is renumbered", async () => {
    expect(await resolveImportItem(itemId("d1"), "reject", null)).toEqual(ok);
    expect(await resolveImportItem(itemId("c1"), "reject", null)).toEqual(ok);
    expect(diveRow("d1")).toMatchObject({ source: "IMPORTED", depthMax: 22.4 });
    expect(rows("diveProfileSample")).toHaveLength(30);
    expect(rows("diveLog").map((row) => row.diveNumber).sort()).toEqual([1, 2]);
    expect(rows("diveCertification")).toHaveLength(2);
    expect(items()).toHaveLength(0);
  });
});

describe("the trip of the new dives (CA9)", () => {
  const upload = { trips: [trip("t1")], entries: [dive("d1", 2, { trip: "t1" })] };
  const start = async (trips: Record<string, unknown>[]) => {
    reset({ trip: trips });
    await sync(upload);
  };

  it("goes to the user's one of those dates, and later dives follow", async () => {
    await start([ownTrip("mine", "2025-06-08", "2025-06-20"), ownTrip("late", "2025-06-09", "2025-06-20")]);
    const { items: list } = await listPendingImports(A, 20);
    expect(list[0]).toMatchObject({ kind: "TRIP", candidates: [{ id: "mine" }], dives: 1 });
    expect(await resolveImportItem(itemId("t1"), "accept", "mine")).toEqual(ok);
    expect(rows("trip")).toHaveLength(2);
    expect(diveRow("d1")?.tripId).toBe("mine");
    await sync({ ...upload, entries: [...upload.entries, dive("d2", 3, { trip: "t1" })] });
    expect(diveRow("d2")?.tripId).toBe("mine");
  });

  it("asks which when there are several, and Aceptar todo leaves it waiting", async () => {
    await start([ownTrip("one", "2025-06-01", "2025-06-03"), ownTrip("two", "2025-06-04", "2025-06-08")]);
    expect(await resolveImportItem(itemId("t1"), "accept", null)).toEqual(error("choose_trip"));
    expect(await resolveAllImportItems("accept")).toEqual({ resolved: 0, skipped: 1 });
    expect(await resolveImportItem(itemId("t1"), "accept", "two")).toEqual(ok);
    expect(diveRow("d1")?.tripId).toBe("two");
  });

  it("is created when there is none", async () => {
    await start([]);
    expect(await resolveImportItem(itemId("t1"), "accept", null)).toEqual(ok);
    expect(rows("trip")).toEqual([expect.objectContaining({ userId: A, name: "Mar Rojo", externalId: "t1", source: "IMPORTED" })]);
    expect(diveRow("d1")?.tripId).toBe(rows("trip")[0].id);
  });

  it("stays rejected: no trip, now or later (CA15)", async () => {
    await start([]);
    expect(await resolveImportItem(itemId("t1"), "reject", null)).toEqual(ok);
    expect(items()).toEqual([expect.objectContaining({ kind: "TRIP", externalId: "t1", status: "DISCARDED", diveExternalIds: [] })]);
    const again = await sync({ ...upload, entries: [...upload.entries, dive("d2", 3, { trip: "t1" })] });
    expect(again).toMatchObject({ imported: { dives: 1 }, pending: { trips: 0 }, discarded: { trips: 1 } });
    expect(diveRow("d2")?.tripId).toBeNull();
    expect((await listPendingImports(A, 20)).total).toBe(0);
  });
});

it("a repeated dive that is another brings its trip to decide, and waits for its site", async () => {
  reset({
    diveLog: [{ id: "mine", userId: A, date: new Date("2025-06-01T10:00:00") }],
    diveSite: [{ id: "site", userId: A, name: "Cala del Moro", country: null }],
  });
  await sync({ sites: [site("s1", "Cala del Moro")], trips: [trip("t1")], entries: [dive("d1", 1, { site: "s1", trip: "t1" })] });
  expect(items().map((item) => item.kind).sort()).toEqual(["DIVE", "SITE"]);
  await resolveImportItem(itemId("d1"), "reject", null);
  expect(items().map((item) => [item.kind, item.diveExternalIds]).sort()).toEqual([["SITE", ["d1"]], ["TRIP", ["d1"]]]);
  await resolveImportItem(itemId("s1"), "accept", null);
  await resolveImportItem(itemId("t1"), "accept", null);
  expect(diveRow("d1")).toMatchObject({ diveSiteId: "site", tripId: rows("trip")[0].id });
});

describe("all at once", () => {
  beforeEach(async () => {
    reset({
      diveLog: [{ id: "mine", userId: A, date: new Date("2025-06-01T10:00:00") }],
      diveSite: [{ id: "site", userId: A, name: "Cala del Moro", country: null }],
      diveCertification: [{ id: "cert", userId: A, agency: "PADI", level: "Rescue Diver" }],
    });
    await sync({
      sites: [site("s1", "Cala del Moro")],
      trips: [trip("t1")],
      certifications: [certification("c1")],
      entries: [dive("d1", 1, { trip: "t1", site: "s1" }), dive("d2", 2, { site: "s1" })],
    });
  });

  it("accepting adds nothing", async () => {
    expect(await resolveAllImportItems("accept")).toEqual({ resolved: 3, skipped: 0 });
    expect([rows("diveLog").length, rows("diveSite").length, rows("diveCertification").length]).toEqual([2, 1, 1]);
    expect(items()).toHaveLength(0);
  });

  it("rejecting adds everything, and the trip that comes with a dive is rejected too", async () => {
    expect(await resolveAllImportItems("reject")).toEqual({ resolved: 4, skipped: 0 });
    expect([rows("diveLog").length, rows("diveSite").length, rows("diveCertification").length]).toEqual([3, 2, 2]);
    expect(rows("trip")).toHaveLength(0);
    expect(items()).toEqual([expect.objectContaining({ kind: "TRIP", status: "DISCARDED" })]);
    expect(rows("diveLog").map((row) => row.diveNumber).sort()).toEqual([1, 2, 3]);
  });
});

describe("two users (CA16)", () => {
  beforeEach(async () => {
    reset({
      trip: [ownTrip("trip-a", "2025-06-01", "2025-06-08"), ownTrip("trip-b", "2025-06-01", "2025-06-08", B)],
      diveSite: [{ id: "site-a", userId: A, name: "Cala del Moro", country: null }],
    });
    await sync({
      sites: [site("s1", "Cala del Moro")],
      trips: [trip("t1")],
      entries: [dive("d1", 2, { trip: "t1", site: "s1" })],
    });
  });

  it("each one lists only their own, with only their own trips", async () => {
    expect(await listPendingImports(B, 20)).toEqual({ items: [], total: 0 });
    const { items: list, total } = await listPendingImports(A, 20);
    expect(total).toBe(2);
    expect(list.flatMap((item) => (item.kind === "TRIP" ? item.candidates.map((c) => c.id) : []))).toEqual(["trip-a"]);
  });

  it("don't see in the list something of the other their own item points to", async () => {
    rows("diveSite")[0].userId = B;
    const { items: list } = await listPendingImports(A, 20);
    expect(list.find((item) => item.kind === "SITE")).toMatchObject({ own: null });
    expect(await resolveImportItem(itemId("s1"), "accept", null)).toEqual(error("target_gone"));
  });

  it("can't resolve the other's, nor use their trip: not found, and nothing changes", async () => {
    const before = fakeServiceDb.dump();
    vi.mocked(requireUser).mockResolvedValue(B);
    for (const externalId of ["s1", "t1"]) {
      for (const decision of ["accept", "reject"] as const) {
        expect(await resolveImportItem(itemId(externalId), decision, "trip-b")).toEqual(error("not_found"));
      }
    }
    expect(await resolveAllImportItems("accept")).toEqual({ resolved: 0, skipped: 0 });
    vi.mocked(requireUser).mockResolvedValue(A);
    for (const id of ["trip-b", "only", ""]) {
      expect(await resolveImportItem(itemId("t1"), "accept", id)).toEqual(error("not_found"));
    }
    expect(fakeServiceDb.dump()).toEqual(before);
  });

  it("the second click finds nothing", async () => {
    const id = itemId("t1");
    expect(await resolveImportItem(id, "accept", "trip-a")).toEqual(ok);
    expect(await resolveImportItem(id, "accept", "trip-a")).toEqual(error("not_found"));
  });

  it("ignores arguments that aren't what the page sends", async () => {
    const before = fakeServiceDb.dump();
    expect(await resolveImportItem({ not: "x" } as never, "accept", null)).toEqual(error("not_found"));
    expect(await resolveImportItem(itemId("s1"), "drop" as never, null)).toEqual(error("not_found"));
    expect(await resolveAllImportItems("drop" as never)).toEqual({ resolved: 0, skipped: 0 });
    expect(fakeServiceDb.dump()).toEqual(before);
  });
});

it("shows the first ones and how many there are, in both languages", async () => {
  reset({ trip: [ownTrip("one", "2025-06-01", "2025-06-03"), ownTrip("two", "2025-06-04", "2025-06-08")] });
  await sync({ trips: [trip("t1"), { ...trip("t2"), name: "Otro" }], entries: [dive("d1", 1, { trip: "t1" }), dive("d2", 2, { trip: "t2" })] });
  const { items: list, total } = await listPendingImports(A, 1);
  expect([list.length, total]).toEqual([1, 2]);
  for (const t of [es, en]) {
    const [card] = pendingImportCards(t, list);
    expect(card).toMatchObject({ title: "Mar Rojo", question: t.diveImportsTripMany, accept: t.diveImportsTripUse });
    expect(card.details).toContain(t.diveImportsWaiting(1));
    expect(card.trips.map((option) => option.id)).toEqual(["one", "two"]);
  }
});
