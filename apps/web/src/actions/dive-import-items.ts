"use server";

import { requireUser } from "@/lib/action-auth";
import { NotFoundError } from "@/lib/services/errors";
import { ImportItemError, resolveAllImports, resolveImport, type ImportDecision } from "@/lib/services/dive-import-items";

export type ImportItemResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: "not_found" | "target_gone" | "choose_trip" };

const isDecision = (value: unknown): value is ImportDecision => value === "accept" || value === "reject";

export async function resolveImportItem(id: string, decision: ImportDecision, tripId: string | null): Promise<ImportItemResult> {
  const userId = await requireUser();
  if (typeof id !== "string" || !isDecision(decision) || !(tripId === null || typeof tripId === "string")) {
    return { ok: false, error: "not_found" };
  }
  try {
    await resolveImport(userId, id, decision, tripId);
    return { ok: true };
  } catch (error) {
    if (error instanceof NotFoundError) return { ok: false, error: "not_found" };
    if (error instanceof ImportItemError) return { ok: false, error: error.code };
    throw error;
  }
}

export async function resolveAllImportItems(decision: ImportDecision): Promise<{ resolved: number; skipped: number }> {
  const userId = await requireUser();
  if (!isDecision(decision)) return { resolved: 0, skipped: 0 };
  return resolveAllImports(userId, decision);
}
