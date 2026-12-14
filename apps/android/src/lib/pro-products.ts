// Único sitio con los ID de los productos de Pro en Google Play. Tienen que
// coincidir con los que se dan de alta en Play Console.
export const PRO_SUBSCRIPTION_ID = "sub_pro";
export const PRO_LIFETIME_ID = "sub_pro_vitalicio";

export const PRO_PRODUCT_IDS: readonly string[] = [PRO_SUBSCRIPTION_ID, PRO_LIFETIME_ID];

export type ProOption = "monthly" | "yearly" | "lifetime";

// Orden en que /pro muestra las opciones.
export const PRO_OPTIONS: readonly ProOption[] = ["monthly", "yearly", "lifetime"];

// Planes base de la suscripción sub_pro.
export const PRO_BASE_PLANS: Readonly<Record<"monthly" | "yearly", string>> = {
  monthly: "mensual",
  yearly: "anual",
};
