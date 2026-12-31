import { z } from "zod";
import { PRO_LIFETIME_ID, PRO_SUBSCRIPTION_ID } from "@/lib/pro-products";

export type ProKind = "subscription" | "lifetime";

export interface Entitlement {
  readonly isPro: boolean;
  readonly pending: boolean;
  readonly kind: ProKind | null;
}

export interface PurchaseLike {
  readonly productId: string;
  readonly purchaseState: "pending" | "purchased" | "unknown";
}

export const NO_ENTITLEMENT: Entitlement = { isPro: false, pending: false, kind: null };

// Pro si alguna compra de nuestros productos está pagada; pendiente si alguna
// está pendiente y ninguna pagada. Con suscripción y pago único a la vez, el
// tipo es "subscription" para que ajustes siga enlazando a su gestión.
export function entitlementFrom(purchases: readonly PurchaseLike[]): Entitlement {
  const purchased = purchases.filter((p) => p.purchaseState === "purchased");
  const hasSubscription = purchased.some((p) => p.productId === PRO_SUBSCRIPTION_ID);
  const hasLifetime = purchased.some((p) => p.productId === PRO_LIFETIME_ID);
  if (hasSubscription || hasLifetime) {
    return { isPro: true, pending: false, kind: hasSubscription ? "subscription" : "lifetime" };
  }
  const pending = purchases.some(
    (p) =>
      p.purchaseState === "pending" &&
      (p.productId === PRO_SUBSCRIPTION_ID || p.productId === PRO_LIFETIME_ID),
  );
  return { ...NO_ENTITLEMENT, pending };
}

// Lo que se guarda en AsyncStorage tras cada respuesta de Play.
export const PRO_ENTITLEMENT_KEY = "@tripplanner/pro-entitlement";

export const storedEntitlementSchema = z.object({
  isPro: z.boolean(),
  pending: z.boolean(),
  kind: z.enum(["subscription", "lifetime"]).nullable(),
  checkedAt: z.string(),
});
