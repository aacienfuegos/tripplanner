"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Bot, Check, Hotel, Star, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { useT } from "@/contexts/LanguageContext";
import { acceptAgentSuggestion, dismissAgentSuggestion, type SuggestionResult } from "@/actions/suggestions";

// What the trip shows of its agents' pending suggestions: the block above the
// accommodations or the activities ("Sugerencias de agentes"), and, on the
// trip's page, the notice and the rows of the timeline. What the agent wrote is
// always React text.

export type SuggestionItem = {
  readonly id: string;
  readonly title: string | null;
  readonly details: readonly string[];
  readonly notes: string | null;
  readonly by: string | null;
};

// A row of the timeline: `lead` is the time or the check-in or check-out, and
// `detail` the dates.
export type SuggestionRowData = {
  readonly kind: "ACCOMMODATION" | "ACTIVITY";
  readonly item: SuggestionItem;
  readonly lead: string | null;
  readonly detail: string | null;
};

function SuggestedBy({ name }: { name: string | null }) {
  const { t } = useT();
  if (!name) return null;
  return (
    <Badge variant="outline" className="gap-1 font-normal">
      <Bot className="h-3 w-3" aria-hidden />
      {t.agentsSuggestionBy.replace("{name}", name)}
    </Badge>
  );
}

function SuggestionDetails({ item, notesClassName }: { item: SuggestionItem; notesClassName?: string }) {
  return (
    <>
      {item.details.length > 0 && <p className="text-sm text-muted-foreground break-words">{item.details.join(" · ")}</p>}
      {item.notes && <p className={cn("text-sm whitespace-pre-line break-words", notesClassName)}>{item.notes}</p>}
    </>
  );
}

function SuggestionActions({ tripId, id, onDone }: { tripId: string; id: string; onDone?: () => void }) {
  const { t } = useT();
  const [pending, startTransition] = useTransition();

  function run(action: (tripId: string, id: string) => Promise<SuggestionResult>, done: string) {
    startTransition(async () => {
      try {
        const result = await action(tripId, id);
        if (result.ok) {
          toast.success(done);
          onDone?.();
        } else toast.error(result.error === "invalid" ? t.agentsSuggestionInvalid : t.agentsNotFound);
      } catch {
        toast.error(t.agentsError);
      }
    });
  }

  return (
    <div className="flex flex-wrap gap-2 pt-1">
      <Button size="sm" disabled={pending} onClick={() => run(acceptAgentSuggestion, t.agentsSuggestionAccepted)}>
        <Check className="h-4 w-4 mr-1" aria-hidden />
        {t.agentsSuggestionAccept}
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={pending}
        onClick={() => run(dismissAgentSuggestion, t.agentsSuggestionDismissed)}
      >
        <X className="h-4 w-4 mr-1" aria-hidden />
        {t.agentsSuggestionDismiss}
      </Button>
    </div>
  );
}

function SuggestionCard({ tripId, item }: { tripId: string; item: SuggestionItem }) {
  const { t } = useT();
  return (
    <Card className="border-dashed">
      <CardContent className="p-4 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-medium break-words">{item.title ?? t.agentsSuggestionUnreadable}</p>
          <SuggestedBy name={item.by} />
        </div>
        <SuggestionDetails item={item} notesClassName="line-clamp-4" />
        <SuggestionActions tripId={tripId} id={item.id} />
      </CardContent>
    </Card>
  );
}

// Only while there are pending ones: the first ones, and a line if there are more.
export function AgentSuggestions({
  tripId,
  items,
  more,
}: {
  tripId: string;
  items: readonly SuggestionItem[];
  more: boolean;
}) {
  const { t } = useT();
  if (items.length === 0) return null;
  return (
    <section className="space-y-3" aria-label={t.agentsSuggestionsTitle}>
      <div>
        <h2 className="text-base font-semibold flex items-center gap-2">
          <Bot className="h-4 w-4" aria-hidden />
          {t.agentsSuggestionsTitle}
        </h2>
        <p className="text-sm text-muted-foreground">{t.agentsSuggestionsIntro}</p>
      </div>
      {items.map((item) => (
        <SuggestionCard key={item.id} tripId={tripId} item={item} />
      ))}
      {more && <p className="text-sm text-muted-foreground">{t.agentsSuggestionsMore}</p>}
    </section>
  );
}

// On the trip's page: how many are pending, each kind with the link to its section.
export function SuggestionsNotice({
  tripId,
  accommodations,
  activities,
}: {
  tripId: string;
  accommodations: number;
  activities: number;
}) {
  const { t } = useT();
  const total = accommodations + activities;
  if (total === 0) return null;
  return (
    <section
      className="rounded-lg border border-dashed border-muted-foreground/60 px-4 py-3 text-sm"
      aria-label={t.agentsSuggestionsTitle}
    >
      <p className="font-medium flex items-center gap-2">
        <Bot className="h-4 w-4 shrink-0" aria-hidden />
        {t.agentsSuggestionsPending(total)}
      </p>
      <div className="mt-1 flex flex-wrap gap-x-4">
        {accommodations > 0 && (
          <Link href={`/trips/${tripId}/accommodations`} className="py-1 underline underline-offset-4">
            {t.unitAccommodation(accommodations)}
          </Link>
        )}
        {activities > 0 && (
          <Link href={`/trips/${tripId}/activities`} className="py-1 underline underline-offset-4">
            {t.unitActivity(activities)}
          </Link>
        )}
      </div>
    </section>
  );
}

// A pending suggestion on the timeline. It opens its card right there; if the
// action fails, the card stays open.
export function SuggestionRow({ tripId, row }: { tripId: string; row: SuggestionRowData }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const { item, lead, detail } = row;
  const title = item.title ?? t.agentsSuggestionUnreadable;
  const Icon = row.kind === "ACCOMMODATION" ? Hotel : Star;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger className="flex w-full items-center gap-2 text-left text-xs py-1.5 sm:py-1 px-2 rounded border border-dashed border-muted-foreground/60 hover:bg-muted transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
        <Icon className="h-3 w-3 text-muted-foreground shrink-0" aria-hidden />
        {lead && <span className="font-medium shrink-0">{lead}</span>}
        <span className="text-muted-foreground min-w-0 flex-1 break-words">{detail ? `${title} · ${detail}` : title}</span>
        <Badge variant="outline" className="text-xs h-4 px-1 shrink-0">
          {t.agentsSuggestionTag}
        </Badge>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader className="min-w-0 pr-8">
          <DialogTitle className="leading-snug break-words">{title}</DialogTitle>
        </DialogHeader>
        <div className="min-w-0 space-y-2">
          <SuggestedBy name={item.by} />
          <SuggestionDetails item={item} />
          <SuggestionActions tripId={tripId} id={item.id} onDone={() => setOpen(false)} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
