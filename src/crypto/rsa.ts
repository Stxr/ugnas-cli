import crypto from "node:crypto";

/**
 * Normalize RSA public key PEM returned by UGOS Pro.
 *
 * UGOS often labels an ASN.1 SPKI (SubjectPublicKeyInfo) payload with
 * "-----BEGIN RSA PUBLIC KEY-----" (PKCS#1 header), which causes OpenSSL / Node
 * to fail unless normalized to "-----BEGIN PUBLIC KEY-----".
 */
export function normalizePublicKey(rawPemOrBase64: string): crypto.KeyObject {
  const trimmed = rawPemOrBase64.trim();
  if (!trimmed) {
    throw new Error("Empty RSA public key");
  }

  let pem = trimmed;
  if (!pem.includes("-----BEGIN")) {
    const clean = pem.replace(/\s+/g, "");
    const lines = clean.match(/.{1,64}/g) ?? [];
    pem = ["-----BEGIN PUBLIC KEY-----", ...lines, "-----END PUBLIC KEY-----"].join("\n");
  }

  try {
    return crypto.createPublicKey(pem);
  } catch {
    if (pem.includes("BEGIN RSA PUBLIC KEY")) {
      const asSpki = pem
        .replace(/-----BEGIN RSA PUBLIC KEY-----/g, "-----BEGIN PUBLIC KEY-----")
        .replace(/-----END RSA PUBLIC KEY-----/g, "-----END PUBLIC KEY-----");
      return crypto.createPublicKey(asSpki);
    }
    if (pem.includes("BEGIN PUBLIC KEY")) {
      const asPkcs1 = pem
        .replace(/-----BEGIN PUBLIC KEY-----/g, "-----BEGIN RSA PUBLIC KEY-----")
        .replace(/-----END PUBLIC KEY-----/g, "-----END RSA PUBLIC KEY-----");
      return crypto.createPublicKey(asPkcs1);
    }
    throw new Error("Unsupported or invalid RSA public key format");
  }
}

/**
 * RSA/ECB/PKCS1Padding single-block encryption -> Base64.
 * Matches UGOS desktop `rsa-worker.js` used for password encryption on login.
 */
export function rsaEncryptPkcs1(publicKeyPem: string, plaintext: string): string {
  const key = normalizePublicKey(publicKeyPem);
  const encrypted = crypto.publicEncrypt(
    {
      key,
      padding: crypto.constants.RSA_PKCS1_PADDING,
    },
    Buffer.from(plaintext, "utf8"),
  );
  return encrypted.toString("base64");
}

/**
 * RSA/ECB/PKCS1Padding long-string encryption -> Base64.
 * Matches UGOS V1 `Ew()` / `JSEncrypt.encryptLong()`:
 * when input exceeds (keyByteLength - 11), splits into 117-byte UTF-8 chunks,
 * encrypts each chunk, concatenates raw ciphertexts, and Base64-encodes once.
 */
export function rsaEncryptLongPkcs1(publicKeyPem: string, plaintext: string): string {
  const key = normalizePublicKey(publicKeyPem);
  const modulusBits = key.asymmetricKeyDetails?.modulusLength ?? 2048;
  const keyBytes = Math.ceil(modulusBits / 8);
  const maxSingleBlock = keyBytes - 11;

  const input = Buffer.from(plaintext, "utf8");
  if (input.length <= maxSingleBlock) {
    return crypto
      .publicEncrypt(
        {
          key,
          padding: crypto.constants.RSA_PKCS1_PADDING,
        },
        input,
      )
      .toString("base64");
  }

  // Match UGOS `t.match(/.{1,117}/g)` chunking for long tokens
  const chunkSize = Math.min(117, maxSingleBlock);
  const blocks: Buffer[] = [];
  for (let offset = 0; offset < input.length; offset += chunkSize) {
    const slice = input.subarray(offset, offset + chunkSize);
    blocks.push(
      crypto.publicEncrypt(
        {
          key,
          padding: crypto.constants.RSA_PKCS1_PADDING,
        },
        slice,
      ),
    );
  }
  return Buffer.concat(blocks).toString("base64");
}

/**
 * RSA PKCS#1 v1.5 raw-byte encryption -> Base64URL (used by Security V2 master key).
 */
export function rsaEncryptRawBase64Url(publicKeyPem: string, data: Uint8Array): string {
  const key = normalizePublicKey(publicKeyPem);
  return crypto
    .publicEncrypt(
      {
        key,
        padding: crypto.constants.RSA_PKCS1_PADDING,
      },
      Buffer.from(data),
    )
    .toString("base64url");
}
