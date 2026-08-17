import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "crypto";

// AES-256-GCM at-rest encryption for real user session credentials (ESPN's
// espn_s2/SWID) stored in the leagues table. The key lives only in server
// env (LEAGUE_CREDENTIALS_KEY), never in the database, so a DB-only
// compromise doesn't expose usable credentials. "server-only" makes any
// accidental client-bundle import a build error, matching lib/supabase/admin.ts.
const ALGORITHM = "aes-256-gcm";

function getKey(): Buffer {
  const b64 = process.env.LEAGUE_CREDENTIALS_KEY;
  if (!b64) throw new Error("LEAGUE_CREDENTIALS_KEY is not set.");
  const key = Buffer.from(b64, "base64");
  if (key.length !== 32) throw new Error("LEAGUE_CREDENTIALS_KEY must decode to 32 bytes.");
  return key;
}

// Stored as "<iv>.<authTag>.<ciphertext>", each base64.
export function encryptSecret(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, getKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return [iv, authTag, ciphertext].map((b) => b.toString("base64")).join(".");
}

export function decryptSecret(stored: string): string {
  const [ivB64, authTagB64, ciphertextB64] = stored.split(".");
  if (!ivB64 || !authTagB64 || !ciphertextB64) {
    throw new Error("Malformed encrypted secret.");
  }
  const decipher = createDecipheriv(ALGORITHM, getKey(), Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(authTagB64, "base64"));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(ciphertextB64, "base64")),
    decipher.final(),
  ]);
  return plaintext.toString("utf8");
}
