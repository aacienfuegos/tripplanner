import { backupDatabaseAsync, deserializeDatabaseAsync, type SQLiteDatabase } from "expo-sqlite";
import { File } from "expo-file-system";
import { CURRENT_SCHEMA_VERSION, db, migrate } from "@/db/database";
import { ENCRYPTED_COLUMNS } from "@/crypto/encryptedColumns";
import { ENCRYPTED_FORMAT, encryptText } from "@/crypto/fieldEncryption";
import { checksMatch, deriveKeys, open } from "@/backup/crypto";
import {
  BackupError, HEADER_BYTES, MAX_BACKUP_BYTES,
  asRollbackJournal, base64ToBytes, decodeContent, readHeader,
  type BackupPrefs,
} from "@/backup/format";

// Paso 6.1: el tamaño se mira antes de leer el fichero. Devuelve null si el
// usuario cierra el selector.
export async function pickBackupFile(): Promise<Uint8Array | null> {
  const picked = await File.pickFileAsync();
  if (picked.canceled) return null;
  const size: number | null = picked.result.size;
  if (!size || size > MAX_BACKUP_BYTES) throw new BackupError("notABackup");
  const bytes = await picked.result.bytes();
  if (bytes.length > MAX_BACKUP_BYTES) throw new BackupError("notABackup");
  return bytes;
}

async function schemaOf(database: SQLiteDatabase): Promise<string> {
  const rows = await database.getAllAsync<Record<string, unknown>>(
    "SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name"
  );
  return JSON.stringify(rows);
}

// Pasos 6.7 a 6.12 sobre la base de la copia, abierta en memoria. Nada de
// esto toca la base de la app.
async function checkAndReencrypt(tmp: SQLiteDatabase, schemaVersion: number): Promise<void> {
  const integrity = await tmp.getAllAsync<{ integrity_check: string }>("PRAGMA integrity_check");
  if (integrity.length !== 1 || integrity[0].integrity_check !== "ok") throw new BackupError("damaged");
  const version = await tmp.getFirstAsync<{ user_version: number }>("PRAGMA user_version");
  if (version?.user_version !== schemaVersion) throw new BackupError("damaged");

  migrate(tmp);

  // Lo que se importa no se ejecuta: una base con otras tablas, índices o
  // disparadores que los de la app se rechaza antes de copiarla.
  if ((await schemaOf(tmp)) !== (await schemaOf(db))) throw new BackupError("notABackup");

  const foreignKeyErrors = await tmp.getAllAsync("PRAGMA foreign_key_check");
  if (foreignKeyErrors.length > 0) throw new BackupError("damaged");

  for (const { table, column } of ENCRYPTED_COLUMNS) {
    const rows = await tmp.getAllAsync<{ id: number; value: unknown }>(
      `SELECT id, ${column} AS value FROM ${table} WHERE ${column} IS NOT NULL`
    );
    for (const row of rows) {
      if (typeof row.value !== "string") throw new BackupError("damaged");
      await tmp.runAsync(`UPDATE ${table} SET ${column} = ? WHERE id = ?`, [await encryptText(row.value), row.id]);
    }
  }

  for (const { table, column } of ENCRYPTED_COLUMNS) {
    const rows = await tmp.getAllAsync<{ value: unknown }>(
      `SELECT ${column} AS value FROM ${table} WHERE ${column} IS NOT NULL`
    );
    if (rows.some((row) => typeof row.value !== "string" || !ENCRYPTED_FORMAT.test(row.value))) {
      throw new BackupError("damaged");
    }
  }

  // Al cifrar se sustituyen celdas, y SQLite deja el valor en claro en el
  // espacio libre de la página (expo-sqlite no compila con secure_delete);
  // backupDatabaseAsync copiaría esas páginas tal cual a la base del móvil.
  // VACUUM reconstruye la base sin espacio libre.
  await tmp.execAsync("VACUUM");
}

// Pasos 6.2 a 6.13. Devuelve las preferencias de la copia para que la
// pantalla las aplique con los setters de sus contextos (6.14). Cualquier
// fallo que no sea de los previstos se da como "dañado".
export async function restoreBackup(file: Uint8Array, password: string): Promise<BackupPrefs> {
  try {
    const header = readHeader(file);
    const keys = await deriveKeys(password, header.salt, header.kdf);
    if (!checksMatch(keys.check, header.check)) throw new BackupError("wrongPassword");
    let plaintext: Uint8Array;
    try {
      plaintext = await open(file.subarray(HEADER_BYTES), keys.aesKey, header.nonce, file.subarray(0, HEADER_BYTES));
    } finally {
      keys.aesKey.fill(0);
    }
    const content = decodeContent(plaintext);
    if (content.schemaVersion > CURRENT_SCHEMA_VERSION) throw new BackupError("tooNew");

    const tmp = await deserializeDatabaseAsync(asRollbackJournal(base64ToBytes(content.db)));
    try {
      await checkAndReencrypt(tmp, content.schemaVersion);
      await backupDatabaseAsync({ sourceDatabase: tmp, destDatabase: db });
    } finally {
      await tmp.closeAsync();
    }
    return content.prefs;
  } catch (error) {
    if (error instanceof BackupError) throw error;
    throw new BackupError("damaged");
  }
}
