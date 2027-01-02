/**
 * ProContext — si el usuario tiene Pro. Qué da Pro está en src/lib/pro-limits.ts.
 *
 * La variante full (TripPlanner) tiene Pro siempre, sin compra. En Sub
 * (dive-public) Pro se compra con Google Play Billing (expo-iap): la consulta
 * a Play es lo único que cambia el estado, que se guarda en AsyncStorage para
 * seguir con Pro sin conexión. La comprobación es solo en el móvil (ver
 * docs/tecnico.md).
 * El interruptor de ajustes (setIsPro) fuerza el valor para poder probar los
 * bloqueos: con __DEV__, en las dos variantes; en las APK de develop, solo en
 * TripPlanner (DEV_PRO_TOGGLE, src/lib/dev-tools.ts).
 */
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Alert, AppState } from "react-native";
import { useRouter } from "expo-router";
import Constants from "expo-constants";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  deepLinkToSubscriptions,
  endConnection,
  ErrorCode,
  fetchProducts,
  finishTransaction,
  getAvailablePurchases,
  initConnection,
  purchaseErrorListener,
  purchaseUpdatedListener,
  requestPurchase,
  type ProductOrSubscription,
} from "expo-iap";
import { canCreateTrip, canEditEquipment, FREE_TRIP_LIMIT } from "@/lib/pro-limits";
import { DEV_PRO_TOGGLE } from "@/lib/dev-tools";
import {
  Entitlement,
  entitlementFrom,
  NO_ENTITLEMENT,
  PRO_ENTITLEMENT_KEY,
  ProKind,
  storedEntitlementSchema,
} from "@/lib/pro-entitlement";
import {
  PRO_BASE_PLANS,
  PRO_LIFETIME_ID,
  PRO_PRODUCT_IDS,
  PRO_SUBSCRIPTION_ID,
  ProOption,
} from "@/lib/pro-products";
import { useT } from "@/contexts/I18nContext";

export const PRO_ALWAYS_ON = Constants.expoConfig?.extra?.appVariant === "full";

export interface ProProduct {
  readonly option: ProOption;
  readonly displayPrice: string;
  readonly offerToken: string | null;
}

export type ProductsState =
  | { readonly status: "idle" | "loading" | "error" }
  | { readonly status: "ready"; readonly products: readonly ProProduct[] };

interface ProContextValue {
  isPro: boolean;
  pending: boolean;
  kind: ProKind | null;
  products: ProductsState;
  purchasing: boolean;
  loadProducts: () => Promise<void>;
  purchase: (option: ProOption) => Promise<void>;
  // Vuelve a consultar Play y dice el resultado en una alerta.
  restore: () => Promise<void>;
  manageSubscription: () => Promise<void>;
  setIsPro?: (value: boolean) => void;
}

const ProContext = createContext<ProContextValue | null>(null);

function subscriptionProduct(
  found: readonly ProductOrSubscription[],
  option: "monthly" | "yearly",
): ProProduct | null {
  const sub = found.find((p) => p.id === PRO_SUBSCRIPTION_ID);
  const basePlanId = PRO_BASE_PLANS[option];
  const offers = (sub?.subscriptionOffers ?? []).filter(
    (o) => o.basePlanIdAndroid === basePlanId && o.offerTokenAndroid,
  );
  // La oferta del plan base, no una promoción que cuelgue de él.
  const offer = offers.find((o) => o.id === basePlanId) ?? offers[0];
  if (!offer?.offerTokenAndroid) return null;
  return { option, displayPrice: offer.displayPrice, offerToken: offer.offerTokenAndroid };
}

function errorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

export function ProProvider({ children }: { children: React.ReactNode }) {
  const { t } = useT();
  const tRef = useRef(t);
  tRef.current = t;

  const [entitlement, setEntitlement] = useState<Entitlement>(NO_ENTITLEMENT);
  const [devOverride, setDevOverride] = useState<boolean | null>(null);
  const [products, setProducts] = useState<ProductsState>({ status: "idle" });
  const [purchasing, setPurchasing] = useState(false);
  const connected = useRef(false);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const ensureConnection = useCallback(async () => {
    if (connected.current) return;
    if (!(await initConnection())) throw new Error("billing-unavailable");
    connected.current = true;
  }, []);

  // Las consultas van en cola: una compra que llega mientras otra consulta
  // está en vuelo se vuelve a mirar después, no se pierde.
  const refresh = useCallback((): Promise<Entitlement | null> => {
    const run = queue.current.then(async () => {
      try {
        await ensureConnection();
        const ours = (await getAvailablePurchases()).filter((p) => PRO_PRODUCT_IDS.includes(p.productId));
        // Play reembolsa sola a los tres días la compra que no se confirma.
        // Si una confirmación falla, se reintenta en la siguiente consulta.
        await Promise.allSettled(
          ours
            .filter((p) => p.purchaseState === "purchased" && "isAcknowledgedAndroid" in p && p.isAcknowledgedAndroid === false)
            .map((p) => finishTransaction({ purchase: p, isConsumable: false })),
        );
        const next = entitlementFrom(ours);
        setEntitlement(next);
        await AsyncStorage.setItem(
          PRO_ENTITLEMENT_KEY,
          JSON.stringify({ ...next, checkedAt: new Date().toISOString() }),
        );
        return next;
      } catch {
        connected.current = false;
        return null;
      }
    });
    queue.current = run;
    return run;
  }, [ensureConnection]);

  const handlePurchaseError = useCallback(
    (error: unknown) => {
      setPurchasing(false);
      const code = errorCode(error);
      if (code === ErrorCode.UserCancelled) return;
      if (code === ErrorCode.AlreadyOwned || code === ErrorCode.Pending || code === ErrorCode.DeferredPayment) {
        void refresh();
        return;
      }
      Alert.alert(tRef.current.purchaseFailed);
    },
    [refresh],
  );

  useEffect(() => {
    if (PRO_ALWAYS_ON) return;

    // El estado guardado entra en la cola antes que la primera consulta, para
    // que nunca pise lo que ya haya contestado Play.
    queue.current = (async () => {
      const raw = await AsyncStorage.getItem(PRO_ENTITLEMENT_KEY);
      if (!raw) return;
      try {
        const stored = storedEntitlementSchema.safeParse(JSON.parse(raw));
        if (stored.success) {
          setEntitlement({ isPro: stored.data.isPro, pending: stored.data.pending, kind: stored.data.kind });
        }
      } catch {
        // JSON roto: sin Pro hasta que conteste Play.
      }
    })().catch(() => undefined);
    void refresh();

    let listeners: { remove: () => void }[] = [];
    try {
      listeners = [
        purchaseUpdatedListener(() => {
          setPurchasing(false);
          void refresh();
        }),
        purchaseErrorListener(handlePurchaseError),
      ];
    } catch {
      // Sin el módulo nativo (Expo Go en desarrollo) la app sigue con el
      // estado guardado y el interruptor de ajustes.
    }
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") void refresh();
    });

    return () => {
      listeners.forEach((l) => l.remove());
      appState.remove();
      connected.current = false;
      void endConnection().catch(() => undefined);
    };
  }, [refresh, handlePurchaseError]);

  const loadProducts = useCallback(async () => {
    setProducts({ status: "loading" });
    try {
      await ensureConnection();
      const [subs, inApp] = await Promise.all([
        fetchProducts({ skus: [PRO_SUBSCRIPTION_ID], type: "subs" }),
        fetchProducts({ skus: [PRO_LIFETIME_ID], type: "in-app" }),
      ]);
      const found: ProductOrSubscription[] = [...(subs ?? []), ...(inApp ?? [])];
      const lifetime = found.find((p) => p.id === PRO_LIFETIME_ID);
      const list = [
        subscriptionProduct(found, "monthly"),
        subscriptionProduct(found, "yearly"),
        lifetime ? { option: "lifetime" as const, displayPrice: lifetime.displayPrice, offerToken: null } : null,
      ].filter((p): p is ProProduct => p !== null);
      setProducts(list.length > 0 ? { status: "ready", products: list } : { status: "error" });
    } catch {
      connected.current = false;
      setProducts({ status: "error" });
    }
  }, [ensureConnection]);

  const purchase = useCallback(
    async (option: ProOption) => {
      if (products.status !== "ready") return;
      const product = products.products.find((p) => p.option === option);
      if (!product) return;
      const { offerToken } = product;
      if (option !== "lifetime" && !offerToken) return;
      setPurchasing(true);
      try {
        await ensureConnection();
        if (option === "lifetime") {
          await requestPurchase({ type: "in-app", request: { google: { skus: [PRO_LIFETIME_ID] } } });
        } else if (offerToken) {
          await requestPurchase({
            type: "subs",
            request: {
              google: {
                skus: [PRO_SUBSCRIPTION_ID],
                subscriptionOffers: [{ sku: PRO_SUBSCRIPTION_ID, offerToken }],
              },
            },
          });
        }
      } catch (error) {
        handlePurchaseError(error);
      }
    },
    [products, ensureConnection, handlePurchaseError],
  );

  const manageSubscription = useCallback(async () => {
    try {
      await deepLinkToSubscriptions({
        skuAndroid: PRO_SUBSCRIPTION_ID,
        packageNameAndroid: Constants.expoConfig?.android?.package ?? null,
      });
    } catch {
      Alert.alert(tRef.current.playUnavailable);
    }
  }, []);

  const restore = useCallback(async () => {
    const result = await refresh();
    const tr = tRef.current;
    if (!result) Alert.alert(tr.playUnavailable);
    else if (result.isPro) Alert.alert(tr.restoreDonePro);
    else if (result.pending) Alert.alert(tr.purchasePending);
    else Alert.alert(tr.restoreNothing);
  }, [refresh]);

  const basePro = PRO_ALWAYS_ON || entitlement.isPro;
  const value: ProContextValue = {
    isPro: DEV_PRO_TOGGLE && devOverride !== null ? devOverride : basePro,
    pending: !PRO_ALWAYS_ON && entitlement.pending,
    kind: PRO_ALWAYS_ON ? null : entitlement.kind,
    products,
    purchasing,
    loadProducts,
    purchase,
    restore,
    manageSubscription,
    setIsPro: DEV_PRO_TOGGLE ? setDevOverride : undefined,
  };

  return <ProContext.Provider value={value}>{children}</ProContext.Provider>;
}

export function usePro(): ProContextValue {
  const ctx = useContext(ProContext);
  if (!ctx) throw new Error("usePro must be used within ProProvider");
  return ctx;
}

type GatedFeature = "equipment";

const GATES: Record<GatedFeature, (isPro: boolean) => boolean> = {
  equipment: canEditEquipment,
};

export function useProGate() {
  const { isPro } = usePro();
  const { t } = useT();
  const router = useRouter();

  function requirePro(feature: GatedFeature, action: () => void) {
    if (GATES[feature](isPro)) {
      action();
      return;
    }
    const messages: Record<GatedFeature, { title: string; msg: string }> = {
      equipment: { title: t.proFeatureTitle(t.diveEquipmentTab), msg: t.proEquipmentMsg },
    };
    Alert.alert(messages[feature].title, messages[feature].msg, [
      { text: t.cancel, style: "cancel" },
      { text: t.viewPro, onPress: () => router.push("/pro") },
    ]);
  }

  function requireTripSlot(tripCount: number, action: () => void) {
    if (canCreateTrip(isPro, tripCount)) {
      action();
      return;
    }
    Alert.alert(t.freeLimitReached, t.freeLimitMsg(FREE_TRIP_LIMIT), [
      { text: t.understood, style: "cancel" },
      { text: t.viewPro, onPress: () => router.push("/pro") },
    ]);
  }

  return { requirePro, requireTripSlot };
}
