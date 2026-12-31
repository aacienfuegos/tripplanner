// Todas las columnas que se escriben con encryptText(). La copia las descifra
// al exportar y las vuelve a cifrar con la clave de este móvil al importar: una
// que faltase aquí viajaría cifrada con la clave del otro móvil y no se leería.
export const ENCRYPTED_COLUMNS = [
  { table: "flights", column: "booking_ref" },
  { table: "flights", column: "confirmation_url" },
  { table: "flights", column: "notes" },
  { table: "accommodations", column: "booking_ref" },
  { table: "accommodations", column: "confirmation_url" },
  { table: "accommodations", column: "notes" },
  { table: "activities", column: "booking_ref" },
  { table: "activities", column: "confirmation_url" },
  { table: "activities", column: "notes" },
  { table: "documents", column: "name" },
  { table: "documents", column: "notes" },
] as const;
