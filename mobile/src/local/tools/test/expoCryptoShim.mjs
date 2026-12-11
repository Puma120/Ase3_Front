import { createHash, randomBytes } from "node:crypto";

export const CryptoDigestAlgorithm = { SHA256: "SHA-256" };
export const CryptoEncoding = { BASE64: "base64", HEX: "hex" };

export function getRandomBytes(byteCount) {
  return new Uint8Array(randomBytes(byteCount));
}

export async function digestStringAsync(algorithm, data, options = {}) {
  const alg = algorithm === "SHA-256" ? "sha256" : String(algorithm).toLowerCase().replace("-", "");
  const enc = options.encoding === "base64" ? "base64" : "hex";
  return createHash(alg).update(data).digest(enc);
}
