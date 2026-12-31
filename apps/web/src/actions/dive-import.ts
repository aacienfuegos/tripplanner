"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/action-auth";
import { geocodeDiveSite } from "@/lib/geocode-items";
import { renumberDives } from "@/lib/dive-numbering";
import { comparableName, isSameName } from "@/lib/fuzzy-match";
import { createYielder } from "@/lib/yield";
import {
  createImportedSites,
  createImportedTrip,
  importedCertificationRow,
  importedDiveRow,
  profileSampleRows,
} from "@/lib/services/dive-import-rows";
import {
  divingLogImportPayloadSchema,
  DivingLogImportPayload,
} from "@/lib/schemas";

// Returned as a code rather than a message: the parsing endpoint (route.ts,
// not a Server Action) isn't locale-aware, and the client
// (DiveImportUploadStep) maps each code to a translated string via the same
// t object the rest of the UI uses.
export type DivingLogParseErrorCode =
  | "NO_FILE"
  | "EMPTY_FILE"
  | "FILE_TOO_LARGE"
  | "UNRECOGNIZED_FILE"
  | "EMPTY_PAYLOAD"
  | "BUSY"
  | "UNKNOWN";

export type DivingLogParseResponse =
  | { ok: true; payload: DivingLogImportPayload }
  | { ok: false; errorCode: DivingLogParseErrorCode; maxSizeMb?: number };

export type DivingLogDuplicateFlags = {
  sites: boolean[];
  logs: boolean[];
  certifications: boolean[];
  trips: boolean[];
};

export async function checkDivingLogDuplicates(
  payload: DivingLogImportPayload,
): Promise<DivingLogDuplicateFlags> {
  const userId = await requireUser();
  const data = divingLogImportPayloadSchema.parse(payload);

  const [existingSites, existingLogs, existingCerts, existingTrips] = await Promise.all([
    prisma.diveSite.findMany({ where: { userId, externalId: { not: null } }, select: { externalId: true, name: true } }),
    prisma.diveLog.findMany({ where: { userId, externalId: { not: null } }, select: { externalId: true } }),
    prisma.diveCertification.findMany({ where: { userId, externalId: { not: null } }, select: { externalId: true } }),
    prisma.trip.findMany({ where: { userId, externalId: { not: null } }, select: { externalId: true } }),
  ]);

  const siteExternalIds = new Set(existingSites.map((s) => s.externalId));
  const logExternalIds = new Set(existingLogs.map((l) => l.externalId));
  const certExternalIds = new Set(existingCerts.map((c) => c.externalId));
  const tripExternalIds = new Set(existingTrips.map((t) => t.externalId));

  // Every site of the file against every imported one: in slices, so that a
  // long list doesn't hold the server.
  const pause = createYielder();
  const existingNames = existingSites.map((site) => comparableName(site.name));
  const sites: boolean[] = [];
  for (const site of data.sites) {
    let duplicate = siteExternalIds.has(site.externalId);
    const name = comparableName(site.name);
    for (let i = 0; !duplicate && i < existingNames.length; i++) {
      duplicate = isSameName(existingNames[i], name);
      if (i % 64 === 0) await pause();
    }
    sites.push(duplicate);
  }

  return {
    // Primary signal is externalId (survives reimport of the exact same DivingLog
    // row); a fuzzy name match also flags sites that were entered manually before
    // ever importing, so the user notices the potential overlap.
    sites,
    logs: data.logs.map((l) => logExternalIds.has(l.externalId)),
    certifications: data.certifications.map((c) => certExternalIds.has(c.externalId)),
    trips: data.trips.map((t) => tripExternalIds.has(t.externalId)),
  };
}

export type DivingLogImportResult = {
  sites: number;
  logs: number;
  certifications: number;
  trips: number;
};

export async function bulkImportDivingLog(payload: DivingLogImportPayload): Promise<DivingLogImportResult> {
  const userId = await requireUser();
  const data = divingLogImportPayloadSchema.parse(payload);

  const needsGeocoding: string[] = [];
  const result = await prisma.$transaction(async (tx) => {
    const result: DivingLogImportResult = { sites: 0, logs: 0, certifications: 0, trips: 0 };

    const siteIdByExternalId = new Map<string, string>();
    if (data.sites.length > 0) {
      const existing = await tx.diveSite.findMany({
        where: { userId, externalId: { in: data.sites.map((s) => s.externalId) } },
        select: { id: true, externalId: true },
      });
      for (const e of existing) {
        if (e.externalId) siteIdByExternalId.set(e.externalId, e.id);
      }

      const toCreate = data.sites.filter((s) => !siteIdByExternalId.has(s.externalId));

      const created = await createImportedSites(tx, userId, toCreate);
      for (const site of created) siteIdByExternalId.set(site.externalId, site.id);
      needsGeocoding.push(...created.filter((site) => site.needsGeocoding).map((site) => site.id));
      result.sites = created.length;
    }

    const tripIdByExternalId = new Map<string, string>();
    if (data.trips.length > 0) {
      const existing = await tx.trip.findMany({
        where: { userId, externalId: { in: data.trips.map((t) => t.externalId) } },
        select: { id: true, externalId: true },
      });
      for (const e of existing) {
        if (e.externalId) tripIdByExternalId.set(e.externalId, e.id);
      }

      const toCreate = data.trips.filter((t) => !tripIdByExternalId.has(t.externalId));
      for (const t of toCreate) {
        tripIdByExternalId.set(t.externalId, await createImportedTrip(tx, userId, t));
        result.trips += 1;
      }
    }

    if (data.logs.length > 0) {
      const rows = data.logs.map((log) =>
        importedDiveRow(userId, log, {
          diveSiteId: log.diveSiteExternalId ? (siteIdByExternalId.get(log.diveSiteExternalId) ?? null) : null,
          tripId: log.tripExternalId ? (tripIdByExternalId.get(log.tripExternalId) ?? null) : null,
        }),
      );

      const created = await tx.diveLog.createMany({ data: rows, skipDuplicates: true });
      result.logs = created.count;
      if (created.count > 0) await renumberDives(userId, tx);
    }

    if (data.certifications.length > 0) {
      const rows = data.certifications.map((c) => importedCertificationRow(userId, c));
      const created = await tx.diveCertification.createMany({ data: rows, skipDuplicates: true });
      result.certifications = created.count;
    }

    return result;
  });

  // Diving Log exports almost never include coordinates (verified against
  // #169's real sample: 0/27 sites had Lat/Lon) — fall back to the same
  // best-effort geocoding manual site creation already uses. After the
  // transaction: before it commits, nobody else sees the site.
  for (const id of needsGeocoding) void geocodeDiveSite(id);

  // El perfil profundidad/tiempo se guarda fuera de la transacción anterior:
  // createMany no soporta relaciones anidadas, y con miles de muestras por
  // buceo (buceos con ordenador muestreando cada 2s) un borrado+inserción por
  // buceo dentro de $transaction supera el timeout de transacción interactiva
  // de Prisma (5s por defecto) — ver #169 seguimiento. Se resuelve el id real
  // —nuevo o ya existente, para poder rellenar el perfil en una
  // reimportación— por externalId y se reemplazan sus muestras en un único
  // deleteMany + createMany en vez de uno por buceo.
  const logsWithProfile = data.logs.filter((log) => log.profileSamples.length > 0);
  if (logsWithProfile.length > 0) {
    const matched = await prisma.diveLog.findMany({
      where: { userId, externalId: { in: logsWithProfile.map((l) => l.externalId) } },
      select: { id: true, externalId: true },
    });
    const logIdByExternalId = new Map(matched.map((l) => [l.externalId, l.id]));

    const diveLogIds: string[] = [];
    const sampleRows: ReturnType<typeof profileSampleRows> = [];
    for (const log of logsWithProfile) {
      const diveLogId = logIdByExternalId.get(log.externalId);
      if (!diveLogId) continue;
      diveLogIds.push(diveLogId);
      for (const row of profileSampleRows(diveLogId, log.profileSamples)) sampleRows.push(row);
    }

    if (diveLogIds.length > 0) {
      await prisma.diveProfileSample.deleteMany({ where: { diveLogId: { in: diveLogIds } } });
    }
    if (sampleRows.length > 0) {
      await prisma.diveProfileSample.createMany({ data: sampleRows });
    }
  }

  revalidatePath("/dives");
  return result;
}
