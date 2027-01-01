import "server-only";
import type { AgentSuggestionKind } from "@prisma/client";
import { differenceInCalendarDays, format, isSameDay } from "date-fns";
import { es as esLocale, enUS } from "date-fns/locale";
import { accommodationInputSchema, activityInputSchema } from "@/lib/agent-schemas";
import { formatCurrency } from "@/lib/currency";
import { toDate } from "@/lib/services/dates";
import { listPendingSuggestions, listTripPendingSuggestions, type PendingSuggestion } from "@/lib/services/suggestions";
import type { SuggestionItem, SuggestionRowData } from "@/components/agents/agent-suggestions";
import type { WebTKeys } from "@/i18n";

type SuggestionDates =
  | { readonly kind: "ACCOMMODATION"; readonly checkIn: Date; readonly checkOut: Date }
  | { readonly kind: "ACTIVITY"; readonly scheduledAt: Date | null };

const dateLocale = (t: WebTKeys) => (t.locale === "es" ? esLocale : enUS);

// A suggestion as its card shows it, with the dates it will have if accepted:
// toDate is the conversion of accepting it. One whose data no longer passes the
// schema has neither title nor dates: it still shows in its section, to dismiss it.
function readSuggestion(
  suggestion: PendingSuggestion,
  t: WebTKeys,
  currency: string,
): { item: SuggestionItem; dates: SuggestionDates | null } {
  const locale = dateLocale(t);
  const price = (value: number | null | undefined) =>
    value === null || value === undefined ? [] : [formatCurrency(value, currency, t.dateLocale)];
  const text = (...values: (string | null | undefined)[]) => values.filter((v): v is string => !!v);
  const base = { id: suggestion.id, by: suggestion.grantName, title: null, details: [], notes: null };

  if (suggestion.kind === "ACCOMMODATION") {
    const parsed = accommodationInputSchema.safeParse(suggestion.payload);
    if (!parsed.success) return { item: base, dates: null };
    const a = parsed.data;
    const checkIn = toDate(a.checkIn);
    const checkOut = toDate(a.checkOut);
    return {
      item: {
        ...base,
        title: a.name,
        details: [
          ...text(a.address, a.city),
          `${format(checkIn, "PP", { locale })} – ${format(checkOut, "PP", { locale })}`,
          ...price(a.price),
        ],
        notes: a.notes ?? null,
      },
      dates: { kind: "ACCOMMODATION", checkIn, checkOut },
    };
  }
  const parsed = activityInputSchema.safeParse(suggestion.payload);
  if (!parsed.success) return { item: base, dates: null };
  const a = parsed.data;
  const scheduledAt = toDate(a.scheduledAt) ?? null;
  return {
    item: {
      ...base,
      title: a.name,
      details: [
        ...text(a.location, a.city),
        ...(scheduledAt ? [format(scheduledAt, "PPp", { locale })] : []),
        ...price(a.price),
      ],
      notes: a.description ?? a.notes ?? null,
    },
    dates: { kind: "ACTIVITY", scheduledAt },
  };
}

// The first pending suggestions of a trip's section, as the cards of its block
// show them, and whether there are more.
export async function getSuggestionItems(
  userId: string,
  tripId: string,
  kind: AgentSuggestionKind,
  t: WebTKeys,
  currency: string,
): Promise<{ items: SuggestionItem[]; more: boolean }> {
  const { suggestions, more } = await listPendingSuggestions(userId, tripId, kind);
  return { items: suggestions.map((suggestion) => readSuggestion(suggestion, t, currency).item), more };
}

// `at` orders the row among the day's: for an accommodation, its check-in in
// both rows, as the timeline does with the normal ones.
export type TimelineSuggestion = SuggestionRowData & { readonly key: string; readonly at: Date };

export type PlacedSuggestions = {
  readonly days: readonly (readonly TimelineSuggestion[])[];
  readonly undated: readonly TimelineSuggestion[];
  readonly outside: readonly TimelineSuggestion[];
};

// Where each pending suggestion goes on the timeline, with `days` the days of
// the trip: an accommodation on its check-in and its check-out, and outside the
// trip only if neither is one of its days. One without valid data has no place.
export function placeSuggestions(
  suggestions: readonly PendingSuggestion[],
  days: readonly Date[],
  t: WebTKeys,
  currency: string,
): PlacedSuggestions {
  const byDay: TimelineSuggestion[][] = days.map(() => []);
  const undated: TimelineSuggestion[] = [];
  const outside: TimelineSuggestion[] = [];
  const locale = dateLocale(t);

  for (const suggestion of suggestions) {
    const { item, dates } = readSuggestion(suggestion, t, currency);
    if (!dates) continue;

    if (dates.kind === "ACTIVITY") {
      const at = dates.scheduledAt;
      const row = { key: item.id, kind: dates.kind, item, lead: null, detail: null, at: at ?? new Date(0) };
      if (!at) {
        undated.push(row);
        continue;
      }
      const day = days.findIndex((date) => isSameDay(at, date));
      if (day === -1) outside.push({ ...row, detail: format(at, "d MMM yyyy, HH:mm", { locale }) });
      else byDay[day].push({ ...row, lead: format(at, "HH:mm") });
      continue;
    }

    const { checkIn, checkOut } = dates;
    const nights = differenceInCalendarDays(checkOut, checkIn);
    const stay = (pattern: string) =>
      `${format(checkIn, pattern, { locale })} – ${format(checkOut, pattern, { locale })}` +
      (nights > 0 ? `, ${t.nightsLabel(nights)}` : "");
    const row = { kind: dates.kind, item, at: checkIn };
    const entry = days.findIndex((date) => isSameDay(checkIn, date));
    const exit = days.findIndex((date) => isSameDay(checkOut, date));
    if (entry !== -1) byDay[entry].push({ ...row, key: `${item.id}-in`, lead: t.checkIn, detail: stay("d MMM") });
    if (exit !== -1) byDay[exit].push({ ...row, key: `${item.id}-out`, lead: t.checkOut, detail: stay("d MMM") });
    if (entry === -1 && exit === -1) outside.push({ ...row, key: item.id, lead: null, detail: stay("d MMM yyyy") });
  }

  outside.sort((a, b) => a.at.getTime() - b.at.getTime());
  return { days: byDay, undated, outside };
}

// Every pending suggestion of a trip for its page: how many of each kind,
// counting the ones without valid data, and where they go on the timeline.
export async function getTripSuggestions(
  userId: string,
  tripId: string,
  days: readonly Date[],
  t: WebTKeys,
  currency: string,
): Promise<PlacedSuggestions & { readonly accommodations: number; readonly activities: number }> {
  const suggestions = await listTripPendingSuggestions(userId, tripId);
  const accommodations = suggestions.filter((s) => s.kind === "ACCOMMODATION").length;
  return {
    ...placeSuggestions(suggestions, days, t, currency),
    accommodations,
    activities: suggestions.length - accommodations,
  };
}
