// Único sitio que decide qué es gratis y qué es Pro. Las pantallas y la capa
// de datos preguntan a estas funciones en lugar de comparar por su cuenta.
export const FREE_TRIP_LIMIT = 1;

export type ProFeature = "trips" | "equipment" | "stats" | "importers";

// Beneficios que lista /pro, en este orden. "importers" son los de logbooks
// de otras apps: aún no existen, y serán Pro cuando lleguen.
export const PRO_FEATURES: readonly ProFeature[] = ["trips", "equipment", "stats", "importers"];

export function canCreateTrip(isPro: boolean, tripCount: number): boolean {
  return isPro || tripCount < FREE_TRIP_LIMIT;
}

export function canEditEquipment(isPro: boolean): boolean {
  return isPro;
}

export function canViewStats(isPro: boolean): boolean {
  return isPro;
}
