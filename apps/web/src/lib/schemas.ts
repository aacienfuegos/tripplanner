import { z } from "zod";
import { CURRENCIES, ISO_3166_ALPHA2_CODES, MAX_WEIGHT_GRAMS, SUITCASE_TYPES } from "@tripplanner/shared";

// País: siempre código ISO 3166-1 alpha-2, nunca texto libre — el nombre a
// mostrar se resuelve por locale en el momento del render (ver #264).
export const countryCodeSchema = z.enum(ISO_3166_ALPHA2_CODES);

// Enum opcional de un formulario: un campo sin elegir llega como "" (el campo
// oculto de CountrySelect, un <Select> sin valor). Se trata como si no viniera;
// un valor fuera del enum se sigue rechazando.
export function optionalFormEnum<T extends z.ZodType>(schema: T) {
  return z.preprocess((value) => (value === "" ? undefined : value), schema.optional());
}

export const optionalCountryCodeSchema = optionalFormEnum(countryCodeSchema);

export const isHttpUrl = (url: string) => /^https?:\/\//i.test(url);
export const httpUrl = z.string().refine(isHttpUrl, "La URL debe usar http o https");

// Enums shared by the form schemas below and the typed ones of agent-schemas.ts.
export const flightClassSchema = z.enum(["ECONOMY", "PREMIUM_ECONOMY", "BUSINESS", "FIRST"]);
export const expenseCategorySchema = z.enum(["FLIGHT", "ACCOMMODATION", "FOOD", "TRANSPORT", "ACTIVITY", "SHOPPING", "OTHER"]);
export const accommodationTypeSchema = z.enum(["HOTEL", "HOSTEL", "AIRBNB", "APARTMENT", "RESORT", "OTHER"]);
export const activityTypeSchema = z.enum(["ACTIVITY", "RESTAURANT", "MUSEUM", "TOUR", "TRANSPORT", "SHOW", "OTHER"]);
export const bookingStatusSchema = z.enum(["PENDING", "RESERVED", "CONFIRMED", "CANCELLED"]);
export const documentTypeSchema = z.enum(["PASSPORT", "VISA", "INSURANCE", "TICKET", "VOUCHER", "OTHER"]);
export const taskPrioritySchema = z.enum(["LOW", "MEDIUM", "HIGH"]);
export const diveCurrentSchema = z.enum(["NONE", "LIGHT", "MODERATE", "STRONG"]);
export const diveEntryTypeSchema = z.enum(["SHORE", "BOAT"]);

export const tripStatusSchema = z.enum(["PLANNING", "BOOKED", "ONGOING", "COMPLETED", "CANCELLED"]);

export const tripSchema = z.object({
  name: z.string().min(1, "El nombre es obligatorio"),
  description: z.string().optional(),
  startDate: z.string().min(1, "La fecha de inicio es obligatoria"),
  endDate: z.string().min(1, "La fecha de fin es obligatoria"),
  currency: z.enum(CURRENCIES).default("EUR"),
  budget: z.string().optional(),
  coverImage: z.string().optional(),
});

export const destinationSchema = z.object({
  city: z.string().min(1),
  country: countryCodeSchema,
  arrivalDate: z.string().min(1),
  departureDate: z.string().min(1),
  notes: z.string().optional(),
});

export const flightSchema = z.object({
  airline: z.string().min(1),
  flightNumber: z.string().min(1),
  origin: z.string().min(1),
  destination: z.string().min(1),
  departureAt: z.string().min(1),
  arrivalAt: z.string().min(1),
  bookingRef: z.string().optional(),
  confirmationUrl: httpUrl.optional().or(z.literal("")),
  seatNumber: z.string().optional(),
  class: flightClassSchema.default("ECONOMY"),
  price: z.string().optional(),
  notes: z.string().optional(),
});

export const expenseSchema = z.object({
  category: expenseCategorySchema,
  description: z.string().min(1),
  amount: z.string().min(1),
  currency: z.enum(CURRENCIES).default("EUR"),
  date: z.string().min(1),
  paid: z.string().optional(),
  notes: z.string().optional(),
});

export const accommodationSchema = z.object({
  name: z.string().min(1),
  type: accommodationTypeSchema.default("HOTEL"),
  address: z.string().optional(),
  city: z.string().min(1),
  checkIn: z.string().min(1),
  checkOut: z.string().min(1),
  bookingRef: z.string().optional(),
  confirmationUrl: httpUrl.optional().or(z.literal("")),
  price: z.string().optional(),
  pricePerNight: z.string().optional(),
  notes: z.string().optional(),
});

export const activitySchema = z.object({
  name: z.string().min(1),
  type: activityTypeSchema.default("ACTIVITY"),
  description: z.string().optional(),
  location: z.string().optional(),
  city: z.string().optional(),
  scheduledAt: z.string().optional(),
  duration: z.string().optional(),
  bookingRef: z.string().optional(),
  confirmationUrl: httpUrl.optional().or(z.literal("")),
  price: z.string().optional(),
  status: bookingStatusSchema.default("PENDING"),
  notes: z.string().optional(),
});

export const documentSchema = z.object({
  type: documentTypeSchema,
  name: z.string().min(1),
  fileUrl: httpUrl.optional().or(z.literal("")),
  expiresAt: z.string().optional(),
  notes: z.string().optional(),
});

export const idSchema = z.string().min(1);
export const nullableIdSchema = idSchema.nullable();
// Ids for bulk actions come from the client: each write still filters by tripId.
export const idListSchema = z.array(idSchema).min(1).max(1000);

export const packingItemSchema = z.object({
  name: z.string().trim().min(1, "El nombre es obligatorio"),
  category: z.string().trim().min(1),
  quantity: z.coerce.number().int().min(1).max(9999).default(1),
  suitcaseId: z.string().nullish().transform((v) => v || null),
});

export const suitcaseSchema = z.object({
  name: z.string().trim().min(1, "El nombre es obligatorio"),
  type: z.enum(SUITCASE_TYPES).default("OTHER"),
  weightGrams: z.number().int().min(0).max(MAX_WEIGHT_GRAMS).nullable().default(null),
});

export const taskSchema = z.object({
  title: z.string().min(1, "El título es obligatorio"),
  notes: z.string().optional(),
  dueDate: z.string().optional(),
  priority: taskPrioritySchema.default("MEDIUM"),
});

export const unitSystemSchema = z.enum(["METRIC", "IMPERIAL"]);

export const profileSchema = z.object({
  name: z.string().trim().min(1, "El nombre es obligatorio"),
  image: z.string().url("La URL de la imagen no es válida").optional().or(z.literal("")),
  unitSystem: unitSystemSchema.default("METRIC"),
});

export const diveSourceSchema = z.enum(["MANUAL", "IMPORTED"]);

export const gasMixSchema = z.enum(["AIR", "NITROX", "TRIMIX", "OXYGEN"]);

export const waterTypeSchema = z.enum(["SALT", "FRESH", "BRACKISH", "CHLORINATED"]);

export const diveAreaSchema = z.object({
  name: z.string().min(1, "El nombre es obligatorio"),
  country: optionalCountryCodeSchema,
  notes: z.string().optional(),
});

export const diveSiteSchema = z.object({
  name: z.string().min(1, "El nombre es obligatorio"),
  diveAreaId: z.string().optional(),
  address: z.string().optional(),
  country: optionalCountryCodeSchema,
  region: z.string().optional(),
  notes: z.string().optional(),
});

export const diveLogSchema = z.object({
  tripId: z.string().optional(),
  diveSiteId: z.string().optional(),
  date: z.string().min(1, "La fecha es obligatoria"),
  time: z.string().optional(),
  depthMax: z.string().min(1, "La profundidad máxima es obligatoria"),
  bottomTime: z.string().min(1, "El tiempo de fondo es obligatorio"),
  surfaceInterval: z.string().optional(),
  gasMix: gasMixSchema.default("AIR"),
  o2Percentage: z.string().optional(),
  heliumPercentage: z.string().optional(),
  pressureStart: z.string().optional(),
  pressureEnd: z.string().optional(),
  waterTemp: z.string().optional(),
  airTemp: z.string().optional(),
  visibility: z.string().optional(),
  diveType: z.string().optional(),
  buddyName: z.string().optional(),
  suitType: z.string().optional(),
  weight: z.string().optional(),
  notes: z.string().optional(),
  rating: z
    .string()
    .optional()
    .refine(
      (v) => !v || (Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 5),
      "La valoración debe estar entre 1 y 5",
    ),
  visibilityHorizontal: z.string().optional(),
  current: optionalFormEnum(diveCurrentSchema),
  divemaster: z.string().optional(),
  boat: z.string().optional(),
  entryType: optionalFormEnum(diveEntryTypeSchema),
  decoRequired: z.string().optional(),
  safetyStopMinutes: z.string().optional(),
  minPpo2: z.string().optional(),
  maxPpo2: z.string().optional(),
  cnsPercent: z.string().optional(),
});

export const equipmentCategorySchema = z.enum([
  "WETSUIT",
  "BCD",
  "REGULATOR",
  "COMPUTER",
  "FINS",
  "MASK",
  "TANK",
  "WEIGHT",
  "TORCH",
  "CAMERA",
  "OTHER",
]);

export const equipmentStatusSchema = z.enum(["OWNED", "WISHLIST", "RETIRED", "SOLD"]);

export const diveEquipmentSchema = z.object({
  name: z.string().min(1, "El nombre es obligatorio"),
  category: equipmentCategorySchema,
  status: equipmentStatusSchema.default("OWNED"),
  brand: z.string().optional(),
  model: z.string().optional(),
  size: z.string().optional(),
  serialNumber: z.string().optional(),
  purchaseDate: z.string().optional(),
  purchasePrice: z.string().optional(),
  lastServiceDate: z.string().optional(),
  serviceIntervalMonths: z.string().optional(),
  notes: z.string().optional(),
});

export const diveEquipmentServiceSchema = z.object({
  equipmentId: z.string().min(1),
  date: z.string().min(1, "La fecha es obligatoria"),
  description: z.string().min(1, "La descripción es obligatoria"),
  cost: z.string().optional(),
  notes: z.string().optional(),
});

export const diveCertificationSchema = z.object({
  agency: z.string().min(1, "La entidad certificadora es obligatoria"),
  level: z.string().min(1, "El nivel es obligatorio"),
  certNumber: z.string().optional(),
  issueDate: z.string().optional(),
  instructorName: z.string().optional(),
  notes: z.string().optional(),
});

// ─── Diving Log (SQLite) import ─────────────────────────────────────────────
// Same string-shaped schemas as the manual dive forms above, extended with the
// provenance fields (externalId, site linkage) the import needs to resolve
// relations and dedupe on re-import. Reusing diveSiteSchema/diveLogSchema/
// diveCertificationSchema keeps this external-file boundary validated the
// same way as manual entry.

// The lengths a file may bring (lib/divinglog-parser.ts cuts to them). They are
// here too because the web import gets its data back from the browser, not from
// the reader.
const shortText = z.string().max(200);
const notesText = z.string().max(10_000);
const importId = shortText.min(1);

export const divingLogSiteSchema = diveSiteSchema.extend({
  externalId: importId,
  name: shortText.min(1),
  diveAreaId: shortText.optional(),
  address: shortText.optional(),
  region: shortText.optional(),
  notes: notesText.optional(),
  latitude: z.number().nullable().optional(),
  longitude: z.number().nullable().optional(),
  maxDepth: z.number().nullable().optional(),
  waterType: waterTypeSchema.optional(),
});

// Muestras profundidad/tiempo del ordenador de buceo, cuando el export las
// trae — no todas las inmersiones de Diving Log tienen perfil grabado (p.ej.
// entradas manuales sin ordenador conectado).
const divingLogProfileSampleSchema = z.object({
  seconds: z.number().int().nonnegative(),
  depth: z.number().nonnegative(),
  temp: z.number().nullable().optional().default(null),
  ndlMinutes: z.number().int().nullable().optional().default(null),
});

export const divingLogEntrySchema = diveLogSchema.omit({ diveSiteId: true, tripId: true }).extend({
  externalId: importId,
  diveSiteExternalId: shortText.nullable(),
  tripExternalId: shortText.nullable(),
  date: shortText.min(1),
  depthMax: shortText.min(1),
  bottomTime: shortText.min(1),
  time: shortText.optional(),
  surfaceInterval: shortText.optional(),
  o2Percentage: shortText.optional(),
  heliumPercentage: shortText.optional(),
  pressureStart: shortText.optional(),
  pressureEnd: shortText.optional(),
  waterTemp: shortText.optional(),
  airTemp: shortText.optional(),
  visibility: shortText.optional(),
  diveType: shortText.optional(),
  buddyName: shortText.optional(),
  suitType: shortText.optional(),
  weight: shortText.optional(),
  visibilityHorizontal: shortText.optional(),
  divemaster: shortText.optional(),
  boat: shortText.optional(),
  decoRequired: shortText.optional(),
  safetyStopMinutes: shortText.optional(),
  minPpo2: shortText.optional(),
  maxPpo2: shortText.optional(),
  cnsPercent: shortText.optional(),
  notes: notesText.optional(),
  profileSamples: z.array(divingLogProfileSampleSchema).max(4000).optional().default([]),
});

export const divingLogCertificationSchema = diveCertificationSchema.extend({
  externalId: importId,
  agency: shortText.min(1),
  level: shortText.min(1),
  certNumber: shortText.optional(),
  issueDate: shortText.optional(),
  instructorName: shortText.optional(),
  notes: notesText.optional(),
});

export const divingLogTripSchema = z.object({
  externalId: importId,
  name: shortText.min(1),
  startDate: shortText.min(1),
  endDate: shortText.min(1),
});

const MAX_DIVING_LOG_IMPORT_ROWS = 5000;

export const divingLogImportPayloadSchema = z.object({
  sites: z.array(divingLogSiteSchema).max(MAX_DIVING_LOG_IMPORT_ROWS),
  logs: z.array(divingLogEntrySchema).max(MAX_DIVING_LOG_IMPORT_ROWS),
  certifications: z.array(divingLogCertificationSchema).max(MAX_DIVING_LOG_IMPORT_ROWS),
  trips: z.array(divingLogTripSchema).max(MAX_DIVING_LOG_IMPORT_ROWS),
});

export type DivingLogImportPayload = z.infer<typeof divingLogImportPayloadSchema>;
