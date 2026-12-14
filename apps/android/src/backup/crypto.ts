import { AESEncryptionKey, AESSealedData, aesDecryptAsync, aesEncryptAsync } from "expo-crypto";
import { scryptAsync } from "@noble/hashes/scrypt.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import { BackupError, CHECK_BYTES, type KdfParams } from "@/backup/format";

export interface BackupKeys {
  readonly aesKey: Uint8Array;
  readonly check: Uint8Array;
}

const CHECK_LABEL = utf8ToBytes("tpcopia-check");

// 64 bytes de scrypt: los 32 primeros, la clave AES; con los 32 siguientes,
// una comprobación que va en la cabecera y separa una contraseña incorrecta
// de un fichero dañado sin intentar el descifrado.
export async function deriveKeys(password: string, salt: Uint8Array, params: KdfParams): Promise<BackupKeys> {
  const out = await scryptAsync(utf8ToBytes(password), salt, {
    N: 2 ** params.log2N,
    r: params.r,
    p: params.p,
    dkLen: 64,
    asyncTick: 10,
  });
  const aesKey = out.slice(0, 32);
  const check = hmac(sha256, out.slice(32, 64), CHECK_LABEL).slice(0, CHECK_BYTES);
  out.fill(0);
  return { aesKey, check };
}

export function checksMatch(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function seal(
  plaintext: Uint8Array,
  aesKey: Uint8Array,
  nonce: Uint8Array,
  header: Uint8Array,
): Promise<Uint8Array> {
  const key = await AESEncryptionKey.import(aesKey);
  const sealed = await aesEncryptAsync(plaintext, key, {
    nonce: { bytes: nonce },
    additionalData: header,
  });
  return sealed.ciphertext({ includeTag: true });
}

export async function open(
  ciphertextWithTag: Uint8Array,
  aesKey: Uint8Array,
  nonce: Uint8Array,
  header: Uint8Array,
): Promise<Uint8Array> {
  const key = await AESEncryptionKey.import(aesKey);
  try {
    return await aesDecryptAsync(AESSealedData.fromParts(nonce, ciphertextWithTag), key, {
      additionalData: header,
    });
  } catch {
    throw new BackupError("damaged");
  }
}
