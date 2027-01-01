import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ActivityForm } from "@/components/activities/activity-form";
import * as activities from "@/lib/services/activities";
import type { Activity } from "@/types";

// The form and its action are the real ones; only the service is replaced.
vi.mock("@/lib/services/actor", () => ({
  webActor: vi.fn(async () => ({ kind: "web", userId: "user-1" })),
  redirectIfTripNotFound: (run: Promise<unknown>) => run,
}));
vi.mock("@/lib/services/activities", () => ({ createActivity: vi.fn(), updateActivity: vi.fn() }));

const TRIP_START = new Date("2026-06-07T00:00:00");

const ACTIVITY: Activity = {
  id: "act-1", tripId: "trip-1", name: "Mercado", type: "ACTIVITY", description: null, location: null, city: null,
  latitude: null, longitude: null, scheduledAt: null, duration: null, bookingRef: null, confirmationUrl: null,
  price: null, status: "PENDING", notes: null, agentGrantId: null,
};

function renderForm(activity?: Activity) {
  const onSuccess = vi.fn();
  const { container } = render(
    <ActivityForm tripId="trip-1" activity={activity} tripStartDate={TRIP_START} currency="EUR" onSuccess={onSuccess} />,
  );
  const field = (id: string) => container.querySelector<HTMLInputElement>(`#${id}`)!;
  const submit = () => userEvent.click(container.querySelector<HTMLButtonElement>('button[type="submit"]')!);
  return { field, submit, onSuccess };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("the date of the activity form", () => {
  it("saving an undated activity with only a new name leaves it undated", async () => {
    const { field, submit, onSuccess } = renderForm(ACTIVITY);
    expect(field("scheduledAt").value).toBe("");

    await userEvent.clear(field("name"));
    await userEvent.type(field("name"), "Mercado central");
    await submit();

    await waitFor(() => expect(onSuccess).toHaveBeenCalled());
    expect(activities.updateActivity).toHaveBeenCalledWith(
      expect.anything(),
      "trip-1",
      "act-1",
      expect.objectContaining({ name: "Mercado central", scheduledAt: null }),
    );
  });

  it("a dated activity shows its own date, and a new one proposes the first day of the trip", () => {
    const dated = renderForm({ ...ACTIVITY, scheduledAt: new Date("2026-06-09T10:30:00") });
    expect(dated.field("scheduledAt").value).toBe("2026-06-09T10:30");

    expect(renderForm().field("scheduledAt").value).toBe("2026-06-07T00:00");
  });
});
