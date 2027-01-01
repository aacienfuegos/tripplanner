import "server-only";
import { Prisma, type DiveImportKind } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { Db } from "@/lib/services/audit";

type Removed = { readonly externalId: string | null };

// Deletes something that may have come from Diving Log and, in the same
// transaction, notes that it isn't to come back: the next sync of a device skips
// it (dive-sync.ts). The import from the web doesn't look at this, so the user
// can still recover it there.
export async function deleteForGood<T extends Removed>(
  db: Db,
  userId: string,
  kind: DiveImportKind,
  remove: (tx: Db) => Promise<T>,
): Promise<T> {
  // Already in the transaction of an agent's deletion.
  if (db !== prisma) return removeAndNote(db, userId, kind, remove);
  return prisma.$transaction((tx) => removeAndNote(tx, userId, kind, remove));
}

async function removeAndNote<T extends Removed>(
  tx: Db,
  userId: string,
  kind: DiveImportKind,
  remove: (tx: Db) => Promise<T>,
): Promise<T> {
  const removed = await remove(tx);
  const { externalId } = removed;
  if (externalId) {
    await tx.diveImportItem.upsert({
      where: { userId_kind_externalId: { userId, kind, externalId } },
      create: { userId, kind, externalId, status: "DISCARDED" },
      update: { status: "DISCARDED", payload: Prisma.DbNull, samples: 0, targetId: null, diveExternalIds: [] },
    });
  }
  return removed;
}
