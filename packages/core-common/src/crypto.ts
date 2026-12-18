import { createHash, createHmac } from "node:crypto";

/** Return a lowercase SHA-256 digest. */
export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  return createHash("sha256").update(data).digest("hex");
}

/** Return an HMAC-SHA-256 digest as lowercase hex. */
export function hmacHex(key: string, message: string): string {
  return createHmac("sha256", key).update(message, "utf8").digest("hex");
}
