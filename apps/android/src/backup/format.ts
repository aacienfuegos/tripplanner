import { z } from "zod";

// Fichero .tpcopia: cabecera de HEADER_BYTES en claro y, detrás, el contenido
// cifrado con AES-256-GCM (texto cifrado y etiqueta de 16 bytes). La cabecera
// entera va como datos adicionales autenticados: no se puede cambiar sin que
// falle el descifrado.
//
//   0   7  "TPCOPIA" en ASCII
//   7   1  versión de formato (1)
//   8   1  id de KDF (1 = scrypt)
//   9   1  log2 de N
//  10   1  r
//  11   1  p
//  12  16  sal
//  28  16  comprobación de la contraseña
//  44  12  nonce de GCM

export type BackupErrorCode = "wrongPassword" | "damaged" | "notABackup" | "tooNew";

// El código es lo único que lleva: ningún dato del fichero llega al mensaje.
export class BackupError extends Error {
  constructor(readonly code: BackupErrorCode) {
    super(code);
    this.name = "BackupError";
  }
}

const MAGIC = [0x54, 0x50, 0x43, 0x4f, 0x50, 0x49, 0x41]; // "TPCOPIA"
const FORMAT_VERSION = 1;
const KDF_SCRYPT = 1;
export const SALT_BYTES = 16;
export const CHECK_BYTES = 16;
export const NONCE_BYTES = 12;
const TAG_BYTES = 16;
export const HEADER_BYTES = MAGIC.length + 5 + SALT_BYTES + CHECK_BYTES + NONCE_BYTES;

// Estimación, sin medir: hoy la base de un usuario con muchos viajes no llega
// a unos pocos MB; el peso lo darán los perfiles de inmersión cuando lleguen
// los importadores de logbook (unos 45 bytes por muestra con su índice; 2000
// inmersiones de una hora a 10 s por muestra son unos 32 MB de base y 43 MB
// de fichero, por el base64).
// El tope deja margen sobre eso y acota la memoria de la importación, que
// tiene varias copias del contenido a la vez.
export const MAX_BACKUP_BYTES = 64 * 1024 * 1024;

export interface KdfParams {
  readonly log2N: number;
  readonly r: number;
  readonly p: number;
}

// N = 2^16, r = 8, p = 2: una de las configuraciones mínimas de scrypt de la
// hoja de contraseñas de OWASP.
export const DEFAULT_KDF: KdfParams = { log2N: 16, r: 8, p: 2 };

export interface BackupHeader {
  readonly kdf: KdfParams;
  readonly salt: Uint8Array;
  readonly check: Uint8Array;
  readonly nonce: Uint8Array;
}

export function writeHeader(header: BackupHeader): Uint8Array {
  const out = new Uint8Array(HEADER_BYTES);
  out.set(MAGIC, 0);
  out.set([FORMAT_VERSION, KDF_SCRYPT, header.kdf.log2N, header.kdf.r, header.kdf.p], MAGIC.length);
  out.set(header.salt, 12);
  out.set(header.check, 12 + SALT_BYTES);
  out.set(header.nonce, 12 + SALT_BYTES + CHECK_BYTES);
  return out;
}

// Los límites van antes de derivar nada: una cabecera manipulada no puede
// pedir un scrypt que deje la app sin memoria o colgada.
export function readHeader(file: Uint8Array): BackupHeader {
  if (file.length < HEADER_BYTES + TAG_BYTES) throw new BackupError("notABackup");
  if (MAGIC.some((byte, i) => file[i] !== byte)) throw new BackupError("notABackup");
  const [version, kdfId, log2N, r, p] = file.subarray(MAGIC.length, 12);
  if (version !== FORMAT_VERSION || kdfId !== KDF_SCRYPT) throw new BackupError("notABackup");
  if (log2N < 15 || log2N > 18 || r !== 8 || p < 1 || p > 4) throw new BackupError("notABackup");
  return {
    kdf: { log2N, r, p },
    salt: file.slice(12, 12 + SALT_BYTES),
    check: file.slice(12 + SALT_BYTES, 12 + SALT_BYTES + CHECK_BYTES),
    nonce: file.slice(12 + SALT_BYTES + CHECK_BYTES, HEADER_BYTES),
  };
}

export const backupPrefsSchema = z.object({
  theme: z.enum(["system", "light", "dark"]),
  language: z.enum(["es", "en"]),
  unitSystem: z.enum(["METRIC", "IMPERIAL"]),
});

export type BackupPrefs = z.infer<typeof backupPrefsSchema>;

export const backupContentSchema = z.object({
  app: z.literal("tripplanner"),
  format: z.literal(1),
  schemaVersion: z.number().int().min(1),
  appVariant: z.enum(["full", "dive-public"]),
  createdAt: z.iso.datetime(),
  prefs: backupPrefsSchema,
  db: z.base64(),
});

export type BackupContent = z.infer<typeof backupContentSchema>;

// El JSON del contenido es solo ASCII (enumerados, una fecha ISO y base64),
// así que se pasa a bytes y de vuelta sin depender de TextDecoder.
export function encodeContent(content: BackupContent): Uint8Array {
  const json = JSON.stringify(content);
  const out = new Uint8Array(json.length);
  for (let i = 0; i < json.length; i += 1) {
    const code = json.charCodeAt(i);
    if (code > 0x7f) throw new Error("Backup content is not ASCII");
    out[i] = code;
  }
  return out;
}

export function decodeContent(bytes: Uint8Array): BackupContent {
  if (bytes.some((byte) => byte > 0x7f)) throw new BackupError("damaged");
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytesToBinaryString(bytes));
  } catch {
    throw new BackupError("damaged");
  }
  const result = backupContentSchema.safeParse(parsed);
  if (!result.success) throw new BackupError("damaged");
  return result.data;
}

function bytesToBinaryString(bytes: Uint8Array): string {
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x8000) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
  }
  return chunks.join("");
}

export function bytesToBase64(bytes: Uint8Array): string {
  return btoa(bytesToBinaryString(bytes));
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

export function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

// La base de la app va en WAL, y una imagen con los bytes 18 y 19 de la
// cabecera de SQLite a 2 no se abre en memoria (el VFS en memoria no tiene
// memoria compartida para el WAL): se marcan como diario clásico.
export function asRollbackJournal(image: Uint8Array): Uint8Array {
  if (image.length >= 20) {
    image[18] = 1;
    image[19] = 1;
  }
  return image;
}
