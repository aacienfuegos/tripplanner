// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
import { addDays, format, isSameDay } from "date-fns";
import { en, es } from "@/i18n";
import { placeSuggestions } from "@/lib/suggestion-items";
import { accommodationData } from "@/lib/services/accommodations";
import { activityData } from "@/lib/services/activities";
import type { PendingSuggestion } from "@/lib/services/suggestions";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/geocode-items", () => ({ geocodeAccommodation: vi.fn(), geocodeActivity: vi.fn() }));

// The trip: from April 1st to 10th.
const days = Array.from({ length: 10 }, (_, i) => addDays(new Date(2026, 3, 1), i));

const pending = (id: string, kind: PendingSuggestion["kind"], payload: PendingSuggestion["payload"]): PendingSuggestion => ({
  id,
  tripId: "trip-a",
  grantId: "grant-a",
  kind,
  payload,
  status: "PENDING",
  createdAt: new Date(0),
  resolvedAt: null,
  resultId: null,
  grantName: "Investigador",
});
const stay = (checkIn: string, checkOut: string) => ({ name: "Ryokan", city: "Kurashiki", checkIn, checkOut });
const hotel = (checkIn: string, checkOut: string) => pending("h", "ACCOMMODATION", stay(checkIn, checkOut));
const visit = (id: string, scheduledAt?: string) => pending(id, "ACTIVITY", { name: id, ...(scheduledAt ? { scheduledAt } : {}) });
const place = (...suggestions: PendingSuggestion[]) => placeSuggestions(suggestions, days, en, "EUR");
const found = (placed: ReturnType<typeof place>) =>
  placed.days.flatMap((rows, day) => rows.map((row) => ({ day, key: row.key, lead: row.lead, detail: row.detail })));

describe("where a pending suggestion goes on the timeline", () => {
  it("an accommodation goes on its check-in and its check-out, both with the dates and the nights", () => {
    const placed = place(hotel("2026-04-05", "2026-04-08"));
    const stored = accommodationData(stay("2026-04-05", "2026-04-08"));
    const detail = `${format(stored.checkIn, "d MMM")} – ${format(stored.checkOut, "d MMM")}, 3 nights`;
    expect(found(placed)).toEqual([
      { day: days.findIndex((d) => isSameDay(d, stored.checkIn)), key: "h-in", lead: "Check-in", detail },
      { day: days.findIndex((d) => isSameDay(d, stored.checkOut)), key: "h-out", lead: "Check-out", detail },
    ]);
    expect(placed.outside).toEqual([]);
  });

  it("an activity goes on the day and at the time it will have if accepted", () => {
    const placed = place(visit("v", "2026-04-03T23:30"));
    const stored = activityData({ name: "v", scheduledAt: "2026-04-03T23:30" }).scheduledAt!;
    expect(found(placed)).toEqual([{ day: 2, key: "v", lead: "23:30", detail: null }]);
    expect(placed.days[2][0].at).toEqual(stored);
  });

  it("an activity without a date goes apart, and one outside the trip at the end, by date and with it", () => {
    const placed = place(visit("late", "2026-05-02T10:00"), visit("undated"), visit("early", "2025-12-30T09:15"));
    expect(found(placed)).toEqual([]);
    expect(placed.undated.map((row) => row.key)).toEqual(["undated"]);
    expect(placed.outside.map((row) => [row.key, row.detail])).toEqual([
      ["early", "30 Dec 2025, 09:15"],
      ["late", "2 May 2026, 10:00"],
    ]);
  });

  it("an accommodation is outside only if neither its check-in nor its check-out is a day of the trip", () => {
    const entering = place(hotel("2026-03-25", "2026-04-05"));
    expect(found(entering).map((row) => row.key)).toEqual(["h-out"]);
    expect(entering.outside).toEqual([]);

    const leaving = place(hotel("2026-04-05", "2026-04-20"));
    expect(found(leaving).map((row) => row.key)).toEqual(["h-in"]);
    expect(leaving.outside).toEqual([]);

    const around = place(hotel("2026-03-25", "2026-04-20"));
    expect(found(around)).toEqual([]);
    expect(around.outside).toHaveLength(1);
    expect(around.outside[0]).toMatchObject({ lead: null, detail: expect.stringMatching(/2026 – .*2026, 26 nights$/) });
  });

  it("doesn't write the nights when the check-out isn't after the check-in", () => {
    for (const checkOut of ["2026-04-05", "2026-04-04"]) {
      const rows = found(place(hotel("2026-04-05", checkOut)));
      expect(rows).toHaveLength(2);
      for (const row of rows) expect(row.detail).not.toMatch(/night/);
    }
  });

  it("one whose data isn't valid has no place", () => {
    const placed = place(pending("x", "ACCOMMODATION", { name: "Ryokan" }), pending("y", "ACTIVITY", { scheduledAt: "soon" }));
    expect(found(placed)).toEqual([]);
    expect(placed.undated).toEqual([]);
    expect(placed.outside).toEqual([]);
  });

  it("writes the dates in the language of the page", () => {
    const placed = placeSuggestions([visit("v", "2026-08-02T10:00"), hotel("2026-04-05", "2026-04-06")], days, es, "EUR");
    expect(placed.outside[0].detail).toBe("2 ago 2026, 10:00");
    expect(found(placed)[0].detail).toMatch(/ abr – .* abr, 1 noche$/);
  });
});
