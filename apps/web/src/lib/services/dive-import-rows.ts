import "server-only";
import type { Prisma } from "@prisma/client";
import type { z } from "zod";
import { mapDiveLogInput } from "@/lib/dive-log-mapper";
import type {
  divingLogCertificationSchema,
  divingLogEntrySchema,
  divingLogSiteSchema,
  divingLogTripSchema,
} from "@/lib/schemas";
import type { Db } from "@/lib/services/audit";

// How what comes from a Diving Log file is written, the same for the web import
// (actions/dive-import.ts), the sync of a device (dive-sync.ts) and what the
// user resolves later (dive-import-items.ts).

export type ImportedSite = z.output<typeof divingLogSiteSchema>;
export type ImportedTrip = z.output<typeof divingLogTripSchema>;
export type ImportedCertification = z.output<typeof divingLogCertificationSchema>;
export type ImportedDive = Omit<z.output<typeof divingLogEntrySchema>, "profileSamples">;

type Sample = { seconds: number; depth: number; temp: number | null; ndlMinutes: number | null };

// El área extraída de "{Sitio} - {Área}" (ver splitPlaceName en el parser)
// solo se guardaba como texto libre en `region` — la app tiene una entidad
// DiveArea real que agrupa sitios en la lista y el import nunca la usaba, así
// que sitios de la misma zona aparecían sueltos. Se resuelve/crea por nombre
// (case-insensitive) para agruparlos.
async function areaResolver(tx: Db, userId: string) {
  const existing = await tx.diveArea.findMany({ where: { userId }, select: { id: true, name: true } });
  const idByName = new Map(existing.map((area) => [area.name.trim().toLowerCase(), area.id]));
  return async (name: string, country: string | null): Promise<string> => {
    const key = name.trim().toLowerCase();
    const known = idByName.get(key);
    if (known) return known;
    const created = await tx.diveArea.create({ data: { userId, name, country } });
    idByName.set(key, created.id);
    return created.id;
  };
}

export type CreatedSite = { readonly id: string; readonly externalId: string; readonly needsGeocoding: boolean };

export async function createImportedSites(tx: Db, userId: string, sites: readonly ImportedSite[]): Promise<CreatedSite[]> {
  if (sites.length === 0) return [];
  const areaIdOf = await areaResolver(tx, userId);
  const result: CreatedSite[] = [];
  for (const site of sites) {
    const diveAreaId = site.region ? await areaIdOf(site.region, site.country || null) : null;
    const created = await tx.diveSite.create({
      data: {
        userId,
        diveAreaId,
        name: site.name,
        country: site.country || null,
        region: site.region || null,
        maxDepth: site.maxDepth ?? null,
        waterType: site.waterType ?? null,
        notes: site.notes || null,
        latitude: site.latitude ?? null,
        longitude: site.longitude ?? null,
        source: "IMPORTED",
        externalId: site.externalId,
      },
    });
    const needsGeocoding = created.latitude === null || created.longitude === null;
    result.push({ id: created.id, externalId: site.externalId, needsGeocoding });
  }
  return result;
}

export async function createImportedTrip(tx: Db, userId: string, trip: ImportedTrip): Promise<string> {
  const endDate = new Date(trip.endDate);
  const created = await tx.trip.create({
    data: {
      userId,
      name: trip.name,
      startDate: new Date(trip.startDate),
      endDate,
      // Un viaje importado de un logbook ya sucedió salvo que su fecha de
      // fin todavía esté en el futuro (viaje futuro ya planeado en Diving Log).
      status: endDate < new Date() ? "COMPLETED" : "BOOKED",
      source: "IMPORTED",
      externalId: trip.externalId,
    },
  });
  return created.id;
}

// diveNumber es un valor temporal: quien inserta la fila llama después a
// renumberDives, que lo recalcula por fecha.
export function importedDiveRow(
  userId: string,
  dive: ImportedDive,
  links: { readonly diveSiteId: string | null; readonly tripId: string | null },
): Prisma.DiveLogCreateManyInput {
  return {
    userId,
    diveNumber: 0,
    source: "IMPORTED",
    externalId: dive.externalId,
    tripId: links.tripId,
    ...mapDiveLogInput(dive, links.diveSiteId),
  };
}

export function importedCertificationRow(
  userId: string,
  certification: ImportedCertification,
): Prisma.DiveCertificationCreateManyInput {
  return {
    userId,
    agency: certification.agency,
    level: certification.level,
    certNumber: certification.certNumber || null,
    issueDate: certification.issueDate ? new Date(certification.issueDate) : null,
    instructorName: certification.instructorName || null,
    source: "IMPORTED",
    externalId: certification.externalId,
  };
}

export function profileSampleRows(diveLogId: string, samples: readonly Sample[]): Prisma.DiveProfileSampleCreateManyInput[] {
  return samples.map(({ seconds, depth, temp, ndlMinutes }) => ({ diveLogId, seconds, depth, temp, ndlMinutes }));
}
