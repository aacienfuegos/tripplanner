import "server-only";
import { revalidatePath } from "next/cache";
import { Prisma, type DiveImportItem, type DiveImportKind } from "@prisma/client";
import { renumberDives } from "@/lib/dive-numbering";
import { geocodeDiveSite } from "@/lib/geocode-items";
import { prisma } from "@/lib/prisma";
import { divingLogCertificationSchema, divingLogSiteSchema, divingLogTripSchema } from "@/lib/schemas";
import { toJson, type Db } from "@/lib/services/audit";
import {
  createImportedSites,
  createImportedTrip,
  importedCertificationRow,
  type ImportedTrip,
} from "@/lib/services/dive-import-rows";
import { insertImportedDives, lockDiveImports, pendingDiveSchema } from "@/lib/services/dive-import-state";
import { NotFoundError } from "@/lib/services/errors";

// What a sync left for the user to decide (dive-sync.ts). The user is always
// the one of the session, in every where: an item, a trip or anything else of
// another user is "not found".

export type ImportDecision = "accept" | "reject";

// target_gone: what it looked like no longer exists or already came from Diving
// Log. choose_trip: there are trips on those dates and none was chosen.
export class ImportItemError extends Error {
  constructor(readonly code: "target_gone" | "choose_trip") {
    super(code);
    this.name = "ImportItemError";
  }
}

export type TripCandidate = { readonly id: string; readonly name: string; readonly startDate: Date; readonly endDate: Date };

const pad = (n: number) => String(n).padStart(2, "0");
const dayOf = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

// The user's own trips, not the imported ones.
function manualTrips(db: Db, userId: string): Promise<TripCandidate[]> {
  return db.trip.findMany({
    where: { userId, externalId: null },
    orderBy: { startDate: "asc" },
    select: { id: true, name: true, startDate: true, endDate: true },
  });
}

function onSameDates(trip: ImportedTrip, trips: readonly TripCandidate[]): TripCandidate[] {
  const start = dayOf(new Date(trip.startDate));
  const end = dayOf(new Date(trip.endDate));
  return trips.filter((own) => dayOf(own.startDate) <= end && dayOf(own.endDate) >= start);
}

// ─── The list ────────────────────────────────────────────────────────────────

type Own = { readonly id: string; readonly name: string };
export type PendingImport = { readonly id: string } & (
  | { readonly kind: "SITE"; readonly name: string; readonly region: string | null; readonly dives: number; readonly own: Own | null }
  | { readonly kind: "DIVE"; readonly date: Date; readonly depthMax: number; readonly own: { readonly id: string; readonly depthMax: number } | null }
  | { readonly kind: "CERTIFICATION"; readonly name: string; readonly own: Own | null }
  | {
      readonly kind: "TRIP";
      readonly name: string;
      readonly startDate: Date;
      readonly endDate: Date;
      readonly dives: number;
      readonly candidates: readonly TripCandidate[];
    }
);

export async function listPendingImports(userId: string, take: number): Promise<{ items: PendingImport[]; total: number }> {
  const where = { userId, status: "PENDING" as const };
  const total = await prisma.diveImportItem.count({ where });
  if (total === 0) return { items: [], total };
  const rows = await prisma.diveImportItem.findMany({ where, orderBy: { createdAt: "asc" }, take });
  const targets = (kind: DiveImportKind) => ({
    userId,
    externalId: null,
    id: { in: rows.flatMap((row) => (row.kind === kind && row.targetId ? [row.targetId] : [])) },
  });
  const [sites, dives, certifications, trips] = await Promise.all([
    prisma.diveSite.findMany({ where: targets("SITE"), select: { id: true, name: true } }),
    prisma.diveLog.findMany({ where: targets("DIVE"), select: { id: true, depthMax: true } }),
    prisma.diveCertification.findMany({ where: targets("CERTIFICATION"), select: { id: true, agency: true, level: true } }),
    rows.some((row) => row.kind === "TRIP") ? manualTrips(prisma, userId) : [],
  ]);

  const items = rows.map((row): PendingImport => {
    const { id, kind, targetId } = row;
    const own = <T extends { id: string }>(list: readonly T[]) => list.find((candidate) => candidate.id === targetId) ?? null;
    switch (kind) {
      case "SITE": {
        const site = divingLogSiteSchema.parse(row.payload);
        return { id, kind, name: site.name, region: site.region ?? null, dives: row.diveExternalIds.length, own: own(sites) };
      }
      case "DIVE": {
        const { dive } = pendingDiveSchema.parse(row.payload);
        const date = new Date(`${dive.date}T${dive.time || "00:00"}:00`);
        return { id, kind, date, depthMax: Number(dive.depthMax), own: own(dives) };
      }
      case "CERTIFICATION": {
        const { agency, level } = divingLogCertificationSchema.parse(row.payload);
        const mine = own(certifications);
        return { id, kind, name: `${agency} ${level}`, own: mine && { id: mine.id, name: `${mine.agency} ${mine.level}` } };
      }
      case "TRIP": {
        const trip = divingLogTripSchema.parse(row.payload);
        return {
          id,
          kind,
          name: trip.name,
          startDate: new Date(trip.startDate),
          endDate: new Date(trip.endDate),
          dives: row.diveExternalIds.length,
          candidates: onSameDates(trip, trips),
        };
      }
    }
  });
  return { items, total };
}

// ─── Deciding ────────────────────────────────────────────────────────────────

// The trip of an accepted TRIP: one of the user's, null for a new one, or
// "only" for the only one there may be (Aceptar todo).
type TripChoice = string | null | "only";
// It may have to wait for a sync that is being written.
const TRANSACTION = { timeout: 30_000, maxWait: 10_000 };
type Done = { readonly siteToGeocode?: string; readonly divesAdded?: boolean };

// The dives that went in without their site or trip. One that got another
// meanwhile keeps it.
async function linkWaitingDives(tx: Db, item: DiveImportItem, id: string): Promise<void> {
  if (item.diveExternalIds.length === 0) return;
  const waiting = { userId: item.userId, externalId: { in: item.diveExternalIds } };
  if (item.kind === "SITE") await tx.diveLog.updateMany({ where: { ...waiting, diveSiteId: null }, data: { diveSiteId: id } });
  if (item.kind === "TRIP") await tx.diveLog.updateMany({ where: { ...waiting, tripId: null }, data: { tripId: id } });
}

function findImported(tx: Db, kind: DiveImportKind, userId: string, externalId: string): Promise<{ id: string } | null> {
  const args = { where: { userId, externalId }, select: { id: true } };
  switch (kind) {
    case "SITE":
      return tx.diveSite.findFirst(args);
    case "DIVE":
      return tx.diveLog.findFirst(args);
    case "CERTIFICATION":
      return tx.diveCertification.findFirst(args);
    case "TRIP":
      return tx.trip.findFirst(args);
  }
}

// "Es la misma": what the user has takes the id of Diving Log, and nothing else
// of it changes.
async function adopt(tx: Db, item: DiveImportItem, targetId: string | null): Promise<void> {
  const args = { where: { id: targetId ?? "", userId: item.userId, externalId: null }, data: { externalId: item.externalId } };
  const { count } =
    item.kind === "SITE"
      ? await tx.diveSite.updateMany(args)
      : item.kind === "DIVE"
        ? await tx.diveLog.updateMany(args)
        : item.kind === "CERTIFICATION"
          ? await tx.diveCertification.updateMany(args)
          : await tx.trip.updateMany(args);
  if (count !== 1) throw new ImportItemError("target_gone");
  if (targetId) await linkWaitingDives(tx, item, targetId);
}

async function acceptTrip(tx: Db, item: DiveImportItem, choice: TripChoice): Promise<void> {
  const trip = divingLogTripSchema.parse(item.payload);
  const candidates = onSameDates(trip, await manualTrips(tx, item.userId));
  if (choice !== null && choice !== "only") {
    if (!candidates.some((candidate) => candidate.id === choice)) throw new NotFoundError("Trip");
    return adopt(tx, item, choice);
  }
  if (choice === "only" && candidates.length === 1) return adopt(tx, item, candidates[0].id);
  if (candidates.length > 0) throw new ImportItemError("choose_trip");
  await linkWaitingDives(tx, item, await createImportedTrip(tx, item.userId, trip));
}

// Where a dive created now goes: what already came from Diving Log or, if that
// still waits, nothing yet, and the item remembers the dive.
async function placeOf(tx: Db, item: DiveImportItem, kind: "SITE" | "TRIP", externalId: string | null, trip: ImportedTrip | null) {
  if (!externalId) return null;
  const { userId } = item;
  const found = await findImported(tx, kind, userId, externalId);
  if (found) return found.id;
  const waiting = await tx.diveImportItem.findUnique({ where: { userId_kind_externalId: { userId, kind, externalId } } });
  if (waiting?.status === "PENDING") {
    const diveExternalIds = [...waiting.diveExternalIds, item.externalId];
    await tx.diveImportItem.update({ where: { id: waiting.id, userId }, data: { diveExternalIds } });
  } else if (!waiting && kind === "TRIP" && trip) {
    await tx.diveImportItem.create({
      data: { userId, kind, externalId, payload: toJson(trip), diveExternalIds: [item.externalId] },
    });
  }
  return null;
}

// "Es otra": it is created as the import would have.
async function createAnyway(tx: Db, item: DiveImportItem): Promise<Done> {
  const { userId } = item;
  switch (item.kind) {
    case "SITE": {
      const [site] = await createImportedSites(tx, userId, [divingLogSiteSchema.parse(item.payload)]);
      await linkWaitingDives(tx, item, site.id);
      return site.needsGeocoding ? { siteToGeocode: site.id } : {};
    }
    case "DIVE": {
      const { dive, profile, trip } = pendingDiveSchema.parse(item.payload);
      const diveSiteId = await placeOf(tx, item, "SITE", dive.diveSiteExternalId, null);
      const tripId = await placeOf(tx, item, "TRIP", dive.tripExternalId, trip);
      await insertImportedDives(tx, userId, [{ dive, profile, diveSiteId, tripId }]);
      return { divesAdded: true };
    }
    case "CERTIFICATION": {
      await tx.diveCertification.create({ data: importedCertificationRow(userId, divingLogCertificationSchema.parse(item.payload)) });
      return {};
    }
    case "TRIP":
      return {};
  }
}

async function resolveOne(userId: string, id: string, decision: ImportDecision, choice: TripChoice): Promise<Done> {
  return prisma.$transaction(async (tx) => {
    // The same lock as the sync: it doesn't read the list while this changes it.
    await lockDiveImports(tx, userId);
    // Claimed before anything else: of two clicks at once, one finds nothing.
    const claimed = await tx.diveImportItem.updateMany({ where: { id, userId, status: "PENDING" }, data: { status: "DISCARDED" } });
    const item = claimed.count === 1 ? await tx.diveImportItem.findUnique({ where: { id, userId } }) : null;
    if (!item) throw new NotFoundError("Diving Log item");

    let done: Done = {};
    // Imported from the web meanwhile: there is nothing left to decide.
    const imported = await findImported(tx, item.kind, userId, item.externalId);
    if (imported) await linkWaitingDives(tx, item, imported.id);
    else if (decision === "reject") done = await createAnyway(tx, item);
    else if (item.kind === "TRIP") await acceptTrip(tx, item, choice);
    else await adopt(tx, item, item.targetId);

    if (!imported && decision === "reject" && item.kind === "TRIP") {
      // The only answer to remember: nothing of the user's carries its id.
      await tx.diveImportItem.update({ where: { id, userId }, data: { payload: Prisma.DbNull, diveExternalIds: [] } });
    } else {
      await tx.diveImportItem.delete({ where: { id, userId } });
    }
    return done;
  }, TRANSACTION);
}

async function finish(userId: string, done: readonly Done[]): Promise<void> {
  if (done.some((one) => one.divesAdded)) await renumberDives(userId);
  for (const { siteToGeocode } of done) if (siteToGeocode) void geocodeDiveSite(siteToGeocode);
  revalidatePath("/dives");
  revalidatePath("/trips");
}

export async function resolveImport(
  userId: string,
  id: string,
  decision: ImportDecision,
  tripId: string | null = null,
): Promise<void> {
  // "only" is not something a request may ask for.
  if (tripId === "only") throw new NotFoundError("Trip");
  await finish(userId, [await resolveOne(userId, id, decision, tripId)]);
}

// One by one, each in its own transaction. What needs the user (several trips on
// those dates, something that no longer exists) is left as it was.
export async function resolveAllImports(userId: string, decision: ImportDecision): Promise<{ resolved: number; skipped: number }> {
  const done: Done[] = [];
  let skipped = 0;
  // Sites before dives, so that the dives find theirs, and trips last, because
  // creating a dive may bring one more.
  for (const kind of ["SITE", "DIVE", "CERTIFICATION", "TRIP"] as const) {
    const rows = await prisma.diveImportItem.findMany({
      where: { userId, kind, status: "PENDING" },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    for (const { id } of rows) {
      try {
        done.push(await resolveOne(userId, id, decision, "only"));
      } catch (error) {
        if (!(error instanceof ImportItemError || error instanceof NotFoundError)) throw error;
        skipped++;
      }
    }
  }
  await finish(userId, done);
  return { resolved: done.length, skipped };
}
