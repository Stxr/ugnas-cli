import crypto from "node:crypto";

/**
 * Node.js v20.12+/v22+/v23 removed `RSA_PKCS1_PADDING` from `privateDecrypt`
 * (while keeping it in `publicEncrypt`, which the CLI client uses).
 * For local mock-server tests, we perform raw textbook RSA private decryption
 * (`RSA_NO_PADDING`) and strip RFC 8017 PKCS#1 v1.5 Type 2 padding explicitly.
 */
export function mockDecryptPkcs1Block(privateKeyPem: string, block: Buffer): Buffer {
  const padded = crypto.privateDecrypt(
    { key: privateKeyPem, padding: crypto.constants.RSA_NO_PADDING },
    block,
  );
  if (padded.length < 11 || padded[0] !== 0x00 || padded[1] !== 0x02) {
    throw new Error("Invalid PKCS#1 v1.5 padding header");
  }
  const sepIndex = padded.indexOf(0x00, 2);
  if (sepIndex < 10) {
    throw new Error("Invalid PKCS#1 v1.5 padding separator");
  }
  return padded.subarray(sepIndex + 1);
}

export function mockDecryptLongPkcs1(
  privateKeyPem: string,
  encoded: string,
  encoding: BufferEncoding = "base64",
): Buffer {
  const raw = Buffer.from(encoded, encoding);
  const blockSize = 256; // 2048-bit test key
  const parts: Buffer[] = [];
  for (let offset = 0; offset < raw.length; offset += blockSize) {
    parts.push(mockDecryptPkcs1Block(privateKeyPem, raw.subarray(offset, offset + blockSize)));
  }
  return Buffer.concat(parts);
}
