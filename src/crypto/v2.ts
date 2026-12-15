import crypto from "node:crypto";
import { rsaEncryptRawBase64Url } from "./rsa.js";

export const V2_INFO_TOKEN_KEY = "ugreen-gateway-secure-session:v2:token_key";
export const V2_INFO_BODY_KEY = "ugreen-gateway-secure-session:v2:body_key";
export const V2_HEADERS = {
  cryptoVersion: "X-Ugreen-Crypto-Version",
  sessionId: "X-Ugreen-Session-Id",
  newSessionId: "X-Ugreen-New-Session-Id",
  sessionMasterCode: "X-Ugreen-Session-Master-Code",
  requestTimestamp: "X-Ugreen-Req-Timestamp",
  sessionToken: "X-Ugreen-Session-Token",
  serverTimestamp: "X-Ugreen-Server-Timestamp",
  securityKey: "X-Ugreen-Security-Key",
} as const;

export interface V2SessionDraft {
  sessionId: string;
  sessionMasterKey: Buffer;
  sessionMasterCode: string;
  tokenKey: Buffer;
  bodyKey: Buffer;
}

export function hkdfSha512(ikm: Uint8Array, salt: Uint8Array, info: string, length = 32): Buffer {
  const derived = crypto.hkdfSync(
    "sha512",
    Buffer.from(ikm),
    Buffer.from(salt),
    Buffer.from(info, "utf8"),
    length,
  );
  return Buffer.from(derived);
}

export function v2AesGcmEncrypt(key: Uint8Array, plaintext: string, aad?: string): string {
  if (key.byteLength !== 32) {
    throw new Error(`Invalid V2 AES-256-GCM key length: ${key.byteLength}`);
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", Buffer.from(key), iv, { authTagLength: 16 });
  if (aad !== undefined) {
    cipher.setAAD(Buffer.from(aad, "utf8"));
  }
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, encrypted, tag]).toString("base64url");
}

export function v2AesGcmDecrypt(key: Uint8Array, ciphertext: string, aad?: string): string {
  if (key.byteLength !== 32) {
    throw new Error(`Invalid V2 AES-256-GCM key length: ${key.byteLength}`);
  }
  const raw = Buffer.from(ciphertext, "base64url");
  if (raw.byteLength < 12 + 16) {
    throw new Error("Invalid V2 AES-GCM packet");
  }
  const iv = raw.subarray(0, 12);
  const body = raw.subarray(12, raw.byteLength - 16);
  const tag = raw.subarray(raw.byteLength - 16);
  const decipher = crypto.createDecipheriv("aes-256-gcm", Buffer.from(key), iv, {
    authTagLength: 16,
  });
  if (aad !== undefined) {
    decipher.setAAD(Buffer.from(aad, "utf8"));
  }
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
}

export function buildV2Aad(path: string, sessionId: string, requestTimestamp: number | string): string {
  return [path, sessionId, String(requestTimestamp)].join("\n");
}

export function buildV2TokenEnvelope(tokenKey: Uint8Array, tokenPlain: string, timestamp: number): string {
  const nonce = crypto.randomBytes(6).toString("base64url");
  return v2AesGcmEncrypt(tokenKey, [nonce, tokenPlain, String(timestamp)].join("::"));
}

export function createV2SessionDraft(publicKeyPem: string): V2SessionDraft {
  const sessionId = crypto.randomBytes(24).toString("base64url");
  const sessionMasterKey = crypto.randomBytes(32);
  const sessionMasterCode = rsaEncryptRawBase64Url(publicKeyPem, sessionMasterKey);
  const salt = Buffer.from(sessionId, "utf8");
  const tokenKey = hkdfSha512(sessionMasterKey, salt, V2_INFO_TOKEN_KEY, 32);
  const bodyKey = hkdfSha512(sessionMasterKey, salt, V2_INFO_BODY_KEY, 32);
  return {
    sessionId,
    sessionMasterKey,
    sessionMasterCode,
    tokenKey,
    bodyKey,
  };
}
