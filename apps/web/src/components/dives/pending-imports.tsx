"use client";

import { useState, useTransition } from "react";
import { Check, RefreshCw, X } from "lucide-react";
import { toast } from "sonner";
import { resolveAllImportItems, resolveImportItem } from "@/actions/dive-import-items";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useT } from "@/contexts/LanguageContext";
import type { PendingImportCard } from "@/lib/pending-import-cards";

// "Pendiente de Diving Log", above the tabs of /dives and only while there is
// something: what a sync couldn't decide on its own.

function ImportCard({ card, busy }: { card: PendingImportCard; busy: boolean }) {
  const { t } = useT();
  const [pending, startTransition] = useTransition();
  const [chosen, setChosen] = useState<string | null>(null);
  const several = card.trips.length > 1;
  const tripId = several ? chosen : (card.trips[0]?.id ?? null);
  const disabled = pending || busy;

  function resolve(decision: "accept" | "reject") {
    startTransition(async () => {
      try {
        const result = await resolveImportItem(card.id, decision, decision === "accept" ? tripId : null);
        if (result.ok) toast.success(t.diveImportsDone);
        else if (result.error === "target_gone") toast.error(t.diveImportsTargetGone);
        else if (result.error === "choose_trip") toast.error(t.diveImportsChooseTrip);
        else toast.error(t.agentsNotFound);
      } catch {
        toast.error(t.agentsError);
      }
    });
  }

  return (
    <Card className="border-dashed">
      <CardContent className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline" className="font-normal">
            {card.kind}
          </Badge>
          <p className="min-w-0 font-medium break-words">{card.title}</p>
        </div>
        {card.details.length > 0 && <p className="text-sm text-muted-foreground break-words">{card.details.join(" · ")}</p>}
        <p className="text-sm break-words">{card.question}</p>
        {several && (
          <Select value={chosen} onValueChange={(value) => setChosen(value)}>
            <SelectTrigger className="w-full sm:w-96" aria-label={t.diveImportsTripChoose}>
              <SelectValue>
                {(value: string | null) => card.trips.find((trip) => trip.id === value)?.label ?? t.diveImportsTripChoose}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {card.trips.map((trip) => (
                <SelectItem key={trip.id} value={trip.id}>
                  {trip.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <div className="flex flex-wrap gap-2 pt-1">
          {card.accept && (
            <Button size="sm" disabled={disabled || (several && !chosen)} onClick={() => resolve("accept")}>
              <Check className="h-4 w-4 mr-1" aria-hidden />
              {card.accept}
            </Button>
          )}
          <Button size="sm" variant="outline" disabled={disabled} onClick={() => resolve("reject")}>
            <X className="h-4 w-4 mr-1" aria-hidden />
            {card.reject}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

export function PendingImports({ cards, total }: { cards: readonly PendingImportCard[]; total: number }) {
  const { t } = useT();
  const [pending, startTransition] = useTransition();
  const { confirm, dialog } = useConfirmDialog();
  if (total === 0) return null;

  async function resolveAll(decision: "accept" | "reject") {
    const accepting = decision === "accept";
    const ok = await confirm({
      title: accepting ? t.diveImportsAcceptAllTitle : t.diveImportsRejectAllTitle,
      description: accepting ? t.diveImportsAcceptAllText : t.diveImportsRejectAllText,
      confirmLabel: accepting ? t.diveImportsAcceptAll : t.diveImportsRejectAll,
      cancelLabel: t.cancel,
    });
    if (!ok) return;
    startTransition(async () => {
      try {
        const { resolved, skipped } = await resolveAllImportItems(decision);
        toast.success(t.diveImportsAllDone(resolved, skipped));
      } catch {
        toast.error(t.agentsError);
      }
    });
  }

  return (
    <section className="space-y-3" aria-label={t.diveImportsTitle}>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold flex items-center gap-2">
            <RefreshCw className="h-4 w-4" aria-hidden />
            {t.diveImportsTitle}
          </h2>
          <p className="text-sm text-muted-foreground">{t.diveImportsIntro}</p>
        </div>
        {total > 1 && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" disabled={pending} onClick={() => resolveAll("accept")}>
              {t.diveImportsAcceptAll}
            </Button>
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => resolveAll("reject")}>
              {t.diveImportsRejectAll}
            </Button>
          </div>
        )}
      </div>
      {cards.map((card) => (
        <ImportCard key={card.id} card={card} busy={pending} />
      ))}
      {total > cards.length && <p className="text-sm text-muted-foreground">{t.diveImportsMore(total - cards.length)}</p>}
      {dialog}
    </section>
  );
}
