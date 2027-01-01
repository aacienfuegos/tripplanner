import { deserializeDatabaseAsync } from "expo-sqlite";
import { getRandomBytes } from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import Constants from "expo-constants";
import { db } from "@/db/database";
import { ENCRYPTED_COLUMNS } from "@/crypto/encryptedColumns";
import { decryptText } from "@/crypto/fieldEncryption";
import { deriveKeys, seal } from "@/backup/crypto";
import {
  DEFAULT_KDF, NONCE_BYTES, SALT_BYTES,
  asRollbackJournal, bytesToBase64, concatBytes, encodeContent, writeHeader,
  type BackupPrefs,
} from "@/backup/format";

const MIME_TYPE = "application/octet-stream";
const SHARE_DIR = "backup-share";

function appVariant(): "full" | "dive-public" {
  return Constants.expoConfig?.extra?.appVariant === "dive-public" ? "dive-public" : "full";
}

export function backupFileName(): string {
  const now = new Date();
  const date = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");
  const prefix = appVariant() === "dive-public" ? "sub" : "tripplanner";
  return `${prefix}-copia-${date}.tpcopia`;
}

// Los campos cifrados salen en claro dentro de la copia, que va cifrada con la
// contraseña: el móvil que la importe los vuelve a cifrar con su propia clave.
// VACUUM antes de serializar, para que no salgan en las páginas libres filas
// que el usuario ya había borrado.
async function plainDatabaseImage(): Promise<{ image: Uint8Array; schemaVersion: number }> {
  const copy = await deserializeDatabaseAsync(asRollbackJournal(await db.serializeAsync()));
  try {
    for (const { table, column } of ENCRYPTED_COLUMNS) {
      const rows = await copy.getAllAsync<{ id: number; value: string }>(
        `SELECT id, ${column} AS value FROM ${table} WHERE ${column} IS NOT NULL`
      );
      for (const row of rows) {
        await copy.runAsync(`UPDATE ${table} SET ${column} = ? WHERE id = ?`, [await decryptText(row.value), row.id]);
      }
    }
    await copy.execAsync("VACUUM");
    const version = await copy.getFirstAsync<{ user_version: number }>("PRAGMA user_version");
    return { image: await copy.serializeAsync(), schemaVersion: version?.user_version ?? 0 };
  } finally {
    await copy.closeAsync();
  }
}

export async function createBackup(password: string, prefs: BackupPrefs): Promise<Uint8Array> {
  const { image, schemaVersion } = await plainDatabaseImage();
  const plaintext = encodeContent({
    app: "tripplanner",
    format: 1,
    schemaVersion,
    appVariant: appVariant(),
    createdAt: new Date().toISOString(),
    prefs,
    db: bytesToBase64(image),
  });

  const salt = getRandomBytes(SALT_BYTES);
  const nonce = getRandomBytes(NONCE_BYTES);
  const keys = await deriveKeys(password, salt, DEFAULT_KDF);
  const header = writeHeader({ kdf: DEFAULT_KDF, salt, check: keys.check, nonce });
  try {
    return concatBytes(header, await seal(plaintext, keys.aesKey, nonce, header));
  } finally {
    keys.aesKey.fill(0);
  }
}

// Devuelve false si el usuario cierra el selector sin elegir carpeta.
export async function saveBackupToFolder(bytes: Uint8Array): Promise<boolean> {
  let directory: Directory;
  try {
    directory = await Directory.pickDirectoryAsync();
  } catch {
    return false;
  }
  await directory.createFile(backupFileName(), MIME_TYPE).write(bytes);
  return true;
}

// El temporal ya está cifrado y se borra al cerrarse la hoja de compartir; si
// la app muere antes, lo borra clearShareTemp() en el siguiente arranque.
export async function shareBackup(bytes: Uint8Array): Promise<void> {
  const directory = new Directory(Paths.cache, SHARE_DIR);
  directory.create({ idempotent: true });
  const file = new File(directory, backupFileName());
  try {
    await file.write(bytes);
    await Sharing.shareAsync(file.uri, { mimeType: MIME_TYPE });
  } finally {
    clearShareTemp();
  }
}

export function clearShareTemp(): void {
  const directory = new Directory(Paths.cache, SHARE_DIR);
  if (directory.exists) directory.delete();
}
