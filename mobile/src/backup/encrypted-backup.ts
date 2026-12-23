import { gcm } from "@noble/ciphers/aes";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/ciphers/utils";
import { pbkdf2Async } from "@noble/hashes/pbkdf2";
import { sha256 } from "@noble/hashes/sha256";
import { z } from "zod";
import { randomBytes } from "../random";
import { workspaceBackupSnapshotSchema } from "../storage/snapshot-schema";
import type { WorkspaceBackupSnapshot } from "../storage/types";

const ITERATIONS = 600_000;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MAX_PAYLOAD_BYTES = 32 * 1024 * 1024;
export const MAX_ENCRYPTED_BACKUP_JSON_LENGTH = (MAX_PAYLOAD_BYTES + TAG_BYTES) * 2 + 1024;
const hex = /^[0-9a-f]+$/;
const header = {
  format: "sika-encrypted-backup",
  version: 1,
  cipher: "AES-256-GCM",
  kdf: "PBKDF2-SHA256",
  iterations: ITERATIONS,
} as const;

const envelopeSchema = z.strictObject({
  format: z.literal(header.format),
  version: z.literal(header.version),
  cipher: z.literal(header.cipher),
  kdf: z.literal(header.kdf),
  iterations: z.literal(header.iterations),
  salt: z.string().length(SALT_BYTES * 2).regex(hex),
  iv: z.string().length(IV_BYTES * 2).regex(hex),
  ciphertext: z.string().min((TAG_BYTES + 1) * 2).max((MAX_PAYLOAD_BYTES + TAG_BYTES) * 2)
    .refine((value) => value.length % 2 === 0 && hex.test(value)),
});

function assertPassphrase(passphrase: string) {
  if (!passphrase.trim()) throw new Error("Enter a backup passphrase");
}

function deriveKey(passphrase: string, salt: Uint8Array) {
  return pbkdf2Async(sha256, passphrase, salt, { c: ITERATIONS, dkLen: 32 });
}

export async function encryptBackupPayload(snapshot: WorkspaceBackupSnapshot, passphrase: string): Promise<string> {
  assertPassphrase(passphrase);
  const plaintext = utf8ToBytes(JSON.stringify(workspaceBackupSnapshotSchema.parse(snapshot)));
  if (plaintext.length > MAX_PAYLOAD_BYTES) throw new Error("The workspace backup is too large");
  const [salt, iv] = await Promise.all([randomBytes(SALT_BYTES), randomBytes(IV_BYTES)]);
  const key = await deriveKey(passphrase, salt);
  try {
    const ciphertext = gcm(key, iv).encrypt(plaintext);
    return JSON.stringify({ ...header, salt: bytesToHex(salt), iv: bytesToHex(iv), ciphertext: bytesToHex(ciphertext) });
  } finally {
    key.fill(0);
    plaintext.fill(0);
  }
}

export async function decryptBackupPayload(envelopeJson: string, passphrase: string): Promise<WorkspaceBackupSnapshot> {
  assertPassphrase(passphrase);
  let envelope: z.output<typeof envelopeSchema>;
  try {
    if (envelopeJson.length > MAX_ENCRYPTED_BACKUP_JSON_LENGTH) throw new Error();
    envelope = envelopeSchema.parse(JSON.parse(envelopeJson));
  } catch {
    throw new Error("This is not a supported Sika encrypted backup");
  }

  const key = await deriveKey(passphrase, hexToBytes(envelope.salt));
  let plaintext: Uint8Array;
  try {
    plaintext = gcm(key, hexToBytes(envelope.iv)).decrypt(hexToBytes(envelope.ciphertext));
  } catch {
    throw new Error("Could not unlock the backup: the passphrase is incorrect or the file was altered");
  } finally {
    key.fill(0);
  }

  try {
    return workspaceBackupSnapshotSchema.parse(JSON.parse(new TextDecoder().decode(plaintext)));
  } catch {
    throw new Error("The decrypted file does not contain a valid Sika workspace");
  } finally {
    plaintext.fill(0);
  }
}
