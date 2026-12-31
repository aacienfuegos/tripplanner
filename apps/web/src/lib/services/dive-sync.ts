import "server-only";
import { revalidatePath } from "next/cache";
import type { DiveImportKind, Prisma } from "@prisma/client";
import { renumberDives } from "@/lib/dive-numbering";
import type { DivingLogRawProfile, DivingLogRawResult } from "@/lib/divinglog-parser";
import { comparableName, isSameName, normalize } from "@/lib/fuzzy-match";
import { geocodeDiveSite } from "@/lib/geocode-items";
import type { ImportActor } from "@/lib/oauth/verify";
import { prisma } from "@/lib/prisma";
import {
  divingLogCertificationSchema,
  divingLogSiteSchema,
  divingLogTripSchema,
} from "@/lib/schemas";
import { purgeOldEntries, toJson, type AuditChanges, type Db } from "@/lib/services/audit";
import {
  createImportedSites,
  importedCertificationRow,
  type ImportedCertification,
  type ImportedDive,
  type ImportedSite,
  type ImportedTrip,
} from "@/lib/services/dive-import-rows";
import {
  importedDiveSchema,
  insertImportedDives,
  lockDiveImports,
  type DiveToInsert,
  type PendingDive,
} from "@/lib/services/dive-import-state";
import { createYielder } from "@/lib/yield";

// The sync of a device: only what is new goes in, what already is there stays as
// it is, and what TripPlanner would have to guess waits for the user
// (DiveImportItem, resolved in dive-import-items.ts). All of it or nothing.

export const SYNC_LIMITS = {
  // New samples per upload. The dives that don't fit wait for the next one.
  samplesPerSync: 1_000_000,
  samplesPerUser: 5_000_000,
  dives: 10_000,
  sites: 5_000,
  certifications: 500,
  pending: 500,
  // Comparing site names. The transaction expiring doesn't stop that loop, and
  // meanwhile nobody else can import.
  comparisonMs: 20_000,
};
const TRANSACTION = { timeout: 60_000, maxWait: 10_000 };

export type SyncLimit = "samples" | "dives" | "sites" | "certifications" | "pending" | "time";
export class SyncLimitError extends Error {
  constructor(readonly limit: SyncLimit) {
    super(`Limit exceeded: ${limit}`);
    this.name = "SyncLimitError";
  }
}
// The connection was revoked, or the user stopped being approved, meanwhile.
export class SyncRevokedError extends Error {}

export type SyncCounts = { dives: number; sites: number; certifications: number; trips: number };
export type SyncResult = {
  readonly imported: SyncCounts;
  readonly existing: SyncCounts;
  readonly pending: SyncCounts;
  readonly deferred: SyncCounts;
  readonly discarded: SyncCounts;
};

const COUNT_OF = { DIVE: "dives", SITE: "sites", CERTIFICATION: "certifications", TRIP: "trips" } as const;
const noCounts = (): SyncCounts => ({ dives: 0, sites: 0, certifications: 0, trips: 0 });

type FileDive = { readonly dive: ImportedDive; readonly profile: DivingLogRawProfile | null };
type SyncFile = {
  readonly sites: readonly ImportedSite[];
  readonly dives: readonly FileDive[];
  readonly certifications: readonly ImportedCertification[];
  readonly trips: readonly ImportedTrip[];
};

// The same schemas as the web import. A row whose id comes twice counts once.
export async function readSyncFile(raw: DivingLogRawResult): Promise<SyncFile> {
  const pause = createYielder();
  const unique = async <R extends { externalId: string }, T>(rows: readonly R[], parse: (row: R) => T): Promise<T[]> => {
    const byId = new Map<string, T>();
    for (const row of rows) {
      if (!byId.has(row.externalId)) byId.set(row.externalId, parse(row));
      await pause();
    }
    return [...byId.values()];
  };
  return {
    sites: await unique(raw.sites, (row) => divingLogSiteSchema.parse(row)),
    dives: await unique(raw.entries, (row) => ({ dive: importedDiveSchema.parse(row), profile: row.profile })),
    certifications: await unique(raw.certifications, (row) => divingLogCertificationSchema.parse(row)),
    trips: await unique(raw.trips, (row) => divingLogTripSchema.parse(row)),
  };
}

type Item = {
  readonly id: string;
  readonly kind: DiveImportKind;
  readonly externalId: string;
  readonly status: "PENDING" | "DISCARDED";
  readonly samples: number;
  readonly diveExternalIds: readonly string[];
};

type NewItem = Omit<Prisma.DiveImportItemCreateManyInput, "userId">;

async function readState(tx: Db, userId: string) {
  const where = { userId };
  // Their own tables before the items: something deleted meanwhile is then seen
  // either still there or already noted as discarded, never as new.
  const sites = await tx.diveSite.findMany({ where, select: { id: true, externalId: true, name: true, country: true } });
  const dives = await tx.diveLog.findMany({ where, select: { id: true, externalId: true, date: true } });
  const certifications = await tx.diveCertification.findMany({
    where,
    select: { id: true, externalId: true, agency: true, level: true },
  });
  const trips = await tx.trip.findMany({ where, select: { id: true, externalId: true } });
  const items: Item[] = await tx.diveImportItem.findMany({
    where,
    select: { id: true, kind: true, externalId: true, status: true, samples: true, diveExternalIds: true },
  });
  return { sites, dives, certifications, trips, items };
}

const idsByExternalId = (rows: readonly { id: string; externalId: string | null }[]) =>
  new Map(rows.flatMap((row) => (row.externalId ? [[row.externalId, row.id] as const] : [])));

// The one site typed by hand with the same name, and with a country that
// doesn't say otherwise. With several, none: it can't be told which.
async function lookalikes(sites: readonly ImportedSite[], manual: readonly { id: string; name: string; country: string | null }[]) {
  const pause = createYielder();
  const deadline = performance.now() + SYNC_LIMITS.comparisonMs;
  const known = manual.map((site) => ({ ...site, comparable: comparableName(site.name) }));
  const found = new Map<string, string>();
  for (const site of sites) {
    const name = comparableName(site.name);
    const matches: string[] = [];
    for (let i = 0; i < known.length && matches.length < 2; i++) {
      const { id, country, comparable } = known[i];
      if (!(country && site.country && country !== site.country) && isSameName(comparable, name)) matches.push(id);
      if (i % 64 === 0) {
        if (performance.now() > deadline) throw new SyncLimitError("time");
        await pause();
      }
    }
    if (matches.length === 1) found.set(site.externalId, matches[0]);
  }
  return found;
}

const certificationKey = (c: { agency: string; level: string }) => `${normalize(c.agency)}|${normalize(c.level)}`;
const instantOf = (dive: ImportedDive) => new Date(`${dive.date}T${dive.time || "00:00"}:00`).getTime();
const samplesOf = (dive: FileDive) => dive.profile?.samples ?? 0;

function auditChanges(imported: SyncCounts, pending: SyncCounts): AuditChanges {
  const changes: AuditChanges = {};
  for (const [name, counts] of Object.entries({ imported, pending })) {
    for (const [kind, n] of Object.entries(counts)) if (n > 0) changes[`${name}.${kind}`] = [null, n];
  }
  return changes;
}

export async function syncDivingLog(actor: ImportActor, file: SyncFile): Promise<SyncResult> {
  const { userId, grantId } = actor;
  const { result, needsGeocoding, changed } = await prisma.$transaction(async (tx) => {
    await lockDiveImports(tx, userId);
    const state = await readState(tx, userId);
    const result = { imported: noCounts(), existing: noCounts(), pending: noCounts(), deferred: noCounts(), discarded: noCounts() };
    // Of the pending ones, those this upload adds.
    const proposed = noCounts();
    const itemOf = new Map(state.items.map((item) => [`${item.kind} ${item.externalId}`, item]));
    const newItems: NewItem[] = [];

    const propose = (item: NewItem) => {
      newItems.push(item);
      result.pending[COUNT_OF[item.kind]]++;
      proposed[COUNT_OF[item.kind]]++;
    };
    // The rows of the file nobody has decided on yet; the rest are only counted.
    const fresh = <T>(kind: DiveImportKind, rows: readonly T[], idOf: (row: T) => string, existing: ReadonlyMap<string, string>) =>
      rows.filter((row) => {
        const item = itemOf.get(`${kind} ${idOf(row)}`);
        const outcome = existing.has(idOf(row)) ? "existing" : item?.status === "PENDING" ? "pending" : item ? "discarded" : null;
        if (outcome) result[outcome][COUNT_OF[kind]]++;
        return !outcome;
      });

    // Sites.
    const siteIds = idsByExternalId(state.sites);
    const newSites = fresh("SITE", file.sites, (site) => site.externalId, siteIds);
    const similar = await lookalikes(newSites, state.sites.filter((site) => !site.externalId));
    const sitesToCreate = newSites.filter((site) => !similar.has(site.externalId));
    if (sitesToCreate.length > 0 && siteIds.size + sitesToCreate.length > SYNC_LIMITS.sites) throw new SyncLimitError("sites");
    for (const site of newSites) {
      const targetId = similar.get(site.externalId);
      if (targetId) propose({ kind: "SITE", externalId: site.externalId, targetId, payload: toJson(site) });
    }

    // Dives: how many samples each one has is known before decoding any.
    const importedDives = idsByExternalId(state.dives);
    const manualDives = new Map(state.dives.filter((dive) => !dive.externalId).map((dive) => [dive.date.getTime(), dive.id]));
    const newDives = fresh("DIVE", file.dives, ({ dive }) => dive.externalId, importedDives);
    let newSamples = 0;
    const fits = (dive: FileDive) => newSamples + samplesOf(dive) <= SYNC_LIMITS.samplesPerSync;
    const divesToCreate: FileDive[] = [];
    const repeated: { readonly row: FileDive; readonly targetId: string }[] = [];
    for (const row of newDives) {
      const targetId = manualDives.get(instantOf(row.dive));
      if (targetId) repeated.push({ row, targetId });
      else if (fits(row)) {
        divesToCreate.push(row);
        newSamples += samplesOf(row);
      } else result.deferred.dives++;
    }
    if (divesToCreate.length > 0 && importedDives.size + divesToCreate.length > SYNC_LIMITS.dives) throw new SyncLimitError("dives");

    // Trips: only the ones a new dive belongs to.
    const tripIds = idsByExternalId(state.trips);
    const wantedTrips = new Set(divesToCreate.map(({ dive }) => dive.tripExternalId));
    const tripByExternalId = new Map(file.trips.map((trip) => [trip.externalId, trip]));
    for (const trip of fresh("TRIP", file.trips, (row) => row.externalId, tripIds)) {
      if (wantedTrips.has(trip.externalId)) propose({ kind: "TRIP", externalId: trip.externalId, payload: toJson(trip) });
    }

    // Certifications.
    const importedCertifications = idsByExternalId(state.certifications);
    const manualCertifications = new Map(
      state.certifications.filter((c) => !c.externalId).map((c) => [certificationKey(c), c.id]),
    );
    const newCertifications = fresh("CERTIFICATION", file.certifications, (c) => c.externalId, importedCertifications);
    const certificationsToCreate = newCertifications.filter((c) => !manualCertifications.has(certificationKey(c)));
    if (
      certificationsToCreate.length > 0 &&
      importedCertifications.size + certificationsToCreate.length > SYNC_LIMITS.certifications
    ) {
      throw new SyncLimitError("certifications");
    }

    // Whoever typed hundreds of dives by hand isn't left out: the repeated dives
    // and certifications that don't fit wait for a later upload. Sites and trips
    // can't, because the dives that go in now need them.
    const waiting = state.items.filter((item) => item.status === "PENDING");
    if (newItems.length > 0 && waiting.length + newItems.length > SYNC_LIMITS.pending) throw new SyncLimitError("pending");
    const hasRoom = () => waiting.length + newItems.length < SYNC_LIMITS.pending;
    for (const certification of newCertifications) {
      const targetId = manualCertifications.get(certificationKey(certification));
      if (!targetId) continue;
      const { externalId } = certification;
      if (hasRoom()) propose({ kind: "CERTIFICATION", externalId, targetId, payload: toJson(certification) });
      else result.deferred.certifications++;
    }
    for (const { row, targetId } of repeated) {
      if (!hasRoom() || !fits(row)) {
        result.deferred.dives++;
        continue;
      }
      const { externalId, tripExternalId } = row.dive;
      const payload: PendingDive = { ...row, trip: tripByExternalId.get(tripExternalId ?? "") ?? null };
      propose({ kind: "DIVE", externalId, targetId, samples: samplesOf(row), payload: toJson(payload) });
      newSamples += samplesOf(row);
    }

    if (newSamples > 0) {
      const stored = await tx.diveProfileSample.count({ where: { diveLog: { userId } } });
      const held = waiting.reduce((sum, item) => sum + item.samples, 0);
      if (stored + held + newSamples > SYNC_LIMITS.samplesPerUser) throw new SyncLimitError("samples");
    }

    // From here on it only writes. A dive whose site or trip waits goes in
    // without it, and the item remembers the dive.
    const created = await createImportedSites(tx, userId, sitesToCreate);
    for (const site of created) siteIds.set(site.externalId, site.id);
    const waitingDives = new Map<string, string[]>();
    const link = (kind: "SITE" | "TRIP", externalId: string | null, ids: ReadonlyMap<string, string>, dive: string) => {
      if (!externalId) return null;
      const id = ids.get(externalId);
      if (id) return id;
      const key = `${kind} ${externalId}`;
      const dives = waitingDives.get(key);
      if (dives) dives.push(dive);
      else waitingDives.set(key, [dive]);
      return null;
    };
    const rows = divesToCreate.map(({ dive, profile }): DiveToInsert => ({
      dive,
      profile,
      diveSiteId: link("SITE", dive.diveSiteExternalId, siteIds, dive.externalId),
      tripId: link("TRIP", dive.tripExternalId, tripIds, dive.externalId),
    }));
    result.imported.sites = created.length;
    result.imported.dives = await insertImportedDives(tx, userId, rows);
    if (certificationsToCreate.length > 0) {
      await tx.diveCertification.createMany({ data: certificationsToCreate.map((c) => importedCertificationRow(userId, c)) });
      result.imported.certifications = certificationsToCreate.length;
    }
    if (newItems.length > 0) {
      await tx.diveImportItem.createMany({
        data: newItems.map((item) => ({
          ...item,
          userId,
          diveExternalIds: waitingDives.get(`${item.kind} ${item.externalId}`) ?? [],
        })),
      });
    }
    for (const item of waiting) {
      const more = waitingDives.get(`${item.kind} ${item.externalId}`);
      if (!more) continue;
      await tx.diveImportItem.update({ where: { id: item.id }, data: { diveExternalIds: [...item.diveExternalIds, ...more] } });
    }
    if (result.imported.dives > 0) await renumberDives(userId, tx);

    const changes = auditChanges(result.imported, proposed);
    const changed = Object.keys(changes).length > 0;
    if (changed) {
      await tx.agentAuditEntry.create({
        data: { userId, grantId, entityType: "Dive sync", entityId: grantId, action: "CREATED", changes },
      });
      await purgeOldEntries(tx, userId);
    }

    // Last of all: revoking the connection while the file was being read or
    // written undoes everything.
    const grant = await tx.agentGrant.findUnique({
      where: { id: grantId, userId },
      select: { revokedAt: true, user: { select: { status: true } } },
    });
    if (!grant || grant.revokedAt || grant.user.status !== "APPROVED") throw new SyncRevokedError("Connection revoked");
    return { result, needsGeocoding: created.filter((site) => site.needsGeocoding), changed };
  }, TRANSACTION);

  for (const site of needsGeocoding) void geocodeDiveSite(site.id);
  if (changed) revalidatePath("/dives");
  return result;
}
