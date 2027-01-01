import { format } from "date-fns";
import { enUS, es as esLocale } from "date-fns/locale";
import type { WebTKeys } from "@/i18n";
import type { PendingImport } from "@/lib/services/dive-import-items";

// What the "Pendiente de Diving Log" block shows, already as text: the dates are
// the server's, like in the rest of the logbook. Names come from the user's file
// and are always React text.

export type PendingImportCard = {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly details: readonly string[];
  readonly question: string;
  // null when what it looked like is gone and only adding it is left.
  readonly accept: string | null;
  readonly reject: string;
  // The user's trips it may be; none for the rest, or when it would be created.
  readonly trips: readonly { readonly id: string; readonly label: string }[];
};

export function pendingImportCards(t: WebTKeys, items: readonly PendingImport[]): PendingImportCard[] {
  const locale = t.locale === "es" ? esLocale : enUS;
  const range = (start: Date, end: Date) => `${format(start, "PP", { locale })} – ${format(end, "PP", { locale })}`;
  const waiting = (dives: number) => (dives > 0 ? [t.diveImportsWaiting(dives)] : []);

  return items.map((item): PendingImportCard => {
    const { id } = item;
    switch (item.kind) {
      case "SITE":
        return {
          id,
          kind: t.diveImportsKindSite,
          title: item.name,
          details: [...(item.region ? [item.region] : []), ...waiting(item.dives)],
          question: item.own ? t.diveImportsSite.replace("{name}", () => item.own?.name ?? "") : t.diveImportsTargetGone,
          accept: item.own ? t.diveImportsSameMasculine : null,
          reject: item.own ? t.diveImportsOtherMasculine : t.diveImportsAdd,
          trips: [],
        };
      case "DIVE":
        return {
          id,
          kind: t.diveImportsKindDive,
          title: format(item.date, "PPp", { locale }),
          details: [`${item.depthMax} m`],
          question: item.own ? t.diveImportsDive.replace("{depth}", String(item.own.depthMax)) : t.diveImportsTargetGone,
          accept: item.own ? t.diveImportsSame : null,
          reject: item.own ? t.diveImportsOther : t.diveImportsAdd,
          trips: [],
        };
      case "CERTIFICATION":
        return {
          id,
          kind: t.diveImportsKindCertification,
          title: item.name,
          details: [],
          question: item.own ? t.diveImportsCertification.replace("{name}", () => item.own?.name ?? "") : t.diveImportsTargetGone,
          accept: item.own ? t.diveImportsSame : null,
          reject: item.own ? t.diveImportsOther : t.diveImportsAdd,
          trips: [],
        };
      case "TRIP": {
        const [only] = item.candidates;
        return {
          id,
          kind: t.diveImportsKindTrip,
          title: item.name,
          details: [range(item.startDate, item.endDate), ...waiting(item.dives)],
          question:
            item.candidates.length === 0
              ? t.diveImportsTripNone
              : item.candidates.length === 1
                ? t.diveImportsTripOne.replace("{name}", () => only.name)
                : t.diveImportsTripMany,
          accept: only ? t.diveImportsTripUse : t.diveImportsTripCreate,
          reject: t.diveImportsTripLeave,
          trips: item.candidates.map((trip) => ({ id: trip.id, label: `${trip.name} · ${range(trip.startDate, trip.endDate)}` })),
        };
      }
    }
  });
}
