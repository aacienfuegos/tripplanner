import "server-only";
import { z } from "zod";
import { decodeProfile, type DivingLogRawProfile } from "@/lib/divinglog-parser";
import type { Db } from "@/lib/services/audit";
import { divingLogEntrySchema, divingLogTripSchema } from "@/lib/schemas";
import { importedDiveRow, profileSampleRows, type ImportedDive } from "@/lib/services/dive-import-rows";
import { createYielder } from "@/lib/yield";

// What the sync of a device (dive-sync.ts) and the user's answers about it
// (dive-import-items.ts) share.

// Any number that no other advisory lock of the app uses.
const LOCK_CLASS = 1171;
const DIVES_PER_INSERT = 500;
const SAMPLES_PER_INSERT = 5000;

// One import or answer at a time per user. Not a lock on the User row: that
// would hold back, for as long as the import lasts, any insert that points to it.
export async function lockDiveImports(tx: Db, userId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_CLASS}::int, hashtext(${userId}))`;
}

// The payload of a pending dive: enough to create it later without the file.
// Its trip comes too, because a trip is only proposed for dives that went in.
export const importedDiveSchema = divingLogEntrySchema.omit({ profileSamples: true });
export const pendingDiveSchema = z.object({
  dive: importedDiveSchema,
  profile: z
    .object({
      samples: z.number(),
      depth: z.string(),
      intervalSeconds: z.number(),
      temp: z.string().nullable(),
      ndl: z.string().nullable(),
    })
    .nullable(),
  trip: divingLogTripSchema.nullable(),
});
export type PendingDive = z.output<typeof pendingDiveSchema>;

export type DiveToInsert = {
  readonly dive: ImportedDive;
  readonly profile: DivingLogRawProfile | null;
  readonly diveSiteId: string | null;
  readonly tripId: string | null;
};

type SampleRow = ReturnType<typeof profileSampleRows>[number];

// Not createMany: with a parameter per value, the million samples an upload may
// bring take minutes, and the transaction has one. One JSON parameter per batch
// takes a fraction of that.
async function insertSamples(tx: Db, rows: readonly SampleRow[]): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO "DiveProfileSample" ("id", "diveLogId", "seconds", "depth", "temp", "ndlMinutes")
    SELECT gen_random_uuid()::text, "diveLogId", "seconds", "depth", "temp", "ndlMinutes"
    FROM json_to_recordset(${JSON.stringify(rows)}::json)
      AS sample("diveLogId" text, "seconds" int, "depth" float8, "temp" float8, "ndlMinutes" int)`;
}

// Dives and their profiles. Each profile is decoded when its turn comes, so
// that they are never all in memory.
export async function insertImportedDives(tx: Db, userId: string, dives: readonly DiveToInsert[]): Promise<number> {
  const pause = createYielder();
  let inserted = 0;
  let samples: SampleRow[] = [];
  const flush = async () => {
    if (samples.length > 0) await insertSamples(tx, samples);
    samples = [];
  };
  for (let at = 0; at < dives.length; at += DIVES_PER_INSERT) {
    const batch = dives.slice(at, at + DIVES_PER_INSERT);
    const created = await tx.diveLog.createManyAndReturn({
      data: batch.map(({ dive, diveSiteId, tripId }) => importedDiveRow(userId, dive, { diveSiteId, tripId })),
      select: { id: true, externalId: true },
    });
    inserted += created.length;
    const idByExternalId = new Map(created.map((row) => [row.externalId, row.id]));
    for (const { dive, profile } of batch) {
      const id = idByExternalId.get(dive.externalId);
      if (!id || !profile) continue;
      for (const row of profileSampleRows(id, decodeProfile(profile))) {
        samples.push(row);
        if (samples.length >= SAMPLES_PER_INSERT) await flush();
      }
      await pause();
    }
  }
  await flush();
  return inserted;
}
