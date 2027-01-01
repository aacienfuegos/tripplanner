import "server-only";
import { revalidatePath } from "next/cache";
import { diveCertificationInputSchema, type DiveCertificationInput } from "@/lib/agent-schemas";
import type { Actor } from "@/lib/services/actor";
import { orNotFound, parseInput } from "@/lib/services/errors";
import { auditedCreate, auditedDelete, auditedUpdate } from "@/lib/services/audit";
import { toDate } from "@/lib/services/dates";
import { deleteForGood } from "@/lib/services/dive-import-discards";

export async function createDiveCertification(actor: Actor, input: DiveCertificationInput) {
  const data = parseInput(diveCertificationInputSchema, input);
  const created = await auditedCreate(actor, { entity: "Certification" }, (db, mark) =>
    db.diveCertification.create({ data: { ...data, ...mark, userId: actor.userId, issueDate: toDate(data.issueDate) } }),
  );
  revalidatePath("/dives");
  return created;
}

export async function updateDiveCertification(actor: Actor, id: string, input: Partial<DiveCertificationInput>) {
  const data = parseInput(diveCertificationInputSchema.partial(), input);
  await auditedUpdate(
    actor,
    { entity: "Certification", id },
    (db) => db.diveCertification.findUnique({ where: { id, userId: actor.userId } }),
    (db, mark) =>
      orNotFound(
        "Certification",
        db.diveCertification.update({
          where: { id, userId: actor.userId },
          data: { ...data, ...mark, issueDate: toDate(data.issueDate) },
        }),
      ),
  );
  revalidatePath("/dives");
}

export async function deleteDiveCertification(actor: Actor, id: string) {
  await auditedDelete(actor, { entity: "Certification", id }, (db) =>
    deleteForGood(db, actor.userId, "CERTIFICATION", (tx) =>
      orNotFound("Certification", tx.diveCertification.delete({ where: { id, userId: actor.userId } })),
    ),
  );
  revalidatePath("/dives");
}
