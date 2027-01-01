"use server";

import { requireUser } from "@/lib/action-auth";
import { getOAuthConfig } from "@/lib/oauth/config";
import { claimUserCode, decideDevice } from "@/lib/oauth/device";
import { RateLimiter } from "@/lib/rate-limit";

export type DeviceState =
  | { readonly step: "code"; readonly error?: "code" | "expired" | "unavailable" }
  | { readonly step: "code"; readonly error: "too_many"; readonly minutes: number }
  | {
      readonly step: "confirm";
      readonly userCode: string;
      readonly csrfToken: string;
      readonly error?: "limit" | "invalid";
    }
  | { readonly step: "approved" }
  | { readonly step: "denied" };

// Five wrong codes in ten minutes, per user (RFC 8628, 5.1).
const FAILURES = 5;
const WINDOW_MS = 10 * 60 * 1000;
const failures = new RateLimiter(FAILURES, WINDOW_MS);

// Both actions read the user's status again (requireUser): only an approved one
// gets this far.
export async function submitUserCode(_previous: DeviceState, formData: FormData): Promise<DeviceState> {
  const userId = await requireUser();
  if (!getOAuthConfig()) return { step: "code", error: "unavailable" };
  const now = Date.now();
  const limit = failures.hit(userId, now);
  if (limit.limited) return { step: "code", error: "too_many", minutes: Math.ceil(limit.retryAfterSeconds / 60) };
  const claimed = await claimUserCode(userId, formData.get("userCode"), new Date(now));
  if (!claimed) return { step: "code", error: "code" };
  failures.forget(userId, now);
  return { step: "confirm", ...claimed };
}

export async function submitDeviceDecision(_previous: DeviceState, formData: FormData): Promise<DeviceState> {
  const userId = await requireUser();
  if (!getOAuthConfig()) return { step: "code", error: "unavailable" };
  const text = (key: string) => {
    const value = formData.get(key);
    return typeof value === "string" ? value : "";
  };
  const form = { userCode: text("userCode"), csrfToken: text("csrfToken"), decision: text("decision"), name: text("name") };
  const outcome = await decideDevice(userId, form);
  switch (outcome) {
    case "approved":
    case "denied":
      return { step: outcome };
    case "expired":
      return { step: "code", error: "expired" };
    case "limit":
    case "invalid":
      return { step: "confirm", userCode: form.userCode, csrfToken: form.csrfToken, error: outcome };
  }
}
