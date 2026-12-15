import crypto from "node:crypto";
import type { TokenWhere } from "../types.js";
import { rsaEncryptLongPkcs1 } from "./rsa.js";

/**
 * Generate a 32-character lowercase hex string matching UGOS `pw()` (UUIDv4 without hyphens).
 * Used directly as the 32-byte UTF-8 AES-256-GCM key in Security V1.
 */
export function generateV1AesKey(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

export function md5Hex(input: string): string {
  return crypto.createHash("md5").update(input, "utf8").digest("hex");
}

export function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

/**
 * Encrypt UTF-8 text with AES-256-GCM and pack as Base64(iv[12] || ciphertext || authTag[16]).
 * Matches UGOS Security V1 `sw()`.
 */
export function v1AesGcmEncrypt(
  plaintext: string,
  aesKey: string,
  iv: Buffer = crypto.randomBytes(12),
): string {
  const keyBuf = Buffer.from(aesKey, "utf8");
  if (keyBuf.length !== 32) {
    throw new Error(`Invalid V1 AES-256 key length: ${keyBuf.length}`);
  }
  const cipher = crypto.createCipheriv("aes-256-gcm", keyBuf, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, encrypted, tag]).toString("base64");
}

/**
 * Decrypt Base64(iv[12] || ciphertext || authTag[16]) with AES-256-GCM.
 * Matches UGOS Security V1 `decryptSync()`.
 */
export function v1AesGcmDecrypt(encodedBase64: string, aesKey: string): string {
  const keyBuf = Buffer.from(aesKey, "utf8");
  if (keyBuf.length !== 32) {
    throw new Error(`Invalid V1 AES-256 key length: ${keyBuf.length}`);
  }
  const raw = Buffer.from(encodedBase64, "base64");
  if (raw.length < 12 + 16) {
    throw new Error("Invalid V1 AES-GCM payload: too short");
  }
  const iv = raw.subarray(0, 12);
  const ciphertext = raw.subarray(12, raw.length - 16);
  const tag = raw.subarray(raw.length - 16);

  const decipher = crypto.createDecipheriv("aes-256-gcm", keyBuf, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString("utf8");
}

export interface V1RequestOptions {
  baseUrl: string;
  token: string;
  tokenWhere: TokenWhere;
  enPublicKey: string;
  params?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface V1PreparedRequest {
  headers: Record<string, string>;
  queryString: string;
  bodyString?: string;
  aesKey?: string;
}

/**
 * Serialize flat query params matching `qs.stringify` for simple UGOS queries.
 */
export function serializeQueryParams(
  params: Record<string, string | number | boolean | undefined>,
): string {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) {
      search.append(k, String(v));
    }
  }
  return search.toString();
}

/**
 * Apply UGOS Security V1 signing & encryption to an authenticated request.
 *
 * - Over HTTP: sets X-Ugreen-Security-Key, X-Ugreen-Token (if header mode),
 *   X-Ugreen-Security-Code, encrypts query into ?encrypt_query=..., and encrypts
 *   JSON body into { encrypt_req_body, req_body_sha256 }.
 * - Over HTTPS: sets X-Ugreen-Security-Key and X-Ugreen-Token (or token query),
 *   leaving query/body unencrypted (matching UGOS frontend behavior).
 */
export function prepareV1Request(opts: V1RequestOptions): V1PreparedRequest {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  const params: Record<string, string | number | boolean | undefined> = { ...(opts.params ?? {}) };

  const isHttps = opts.baseUrl.toLowerCase().startsWith("https://");

  headers["X-Ugreen-Security-Key"] = md5Hex(opts.token);
  if (opts.tokenWhere !== "url") {
    headers["X-Ugreen-Token"] = rsaEncryptLongPkcs1(opts.enPublicKey, opts.token);
  } else {
    params.token = opts.token;
  }

  if (isHttps) {
    return {
      headers,
      queryString: serializeQueryParams(params),
      bodyString: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    };
  }

  const aesKey = generateV1AesKey();
  headers["X-Ugreen-Security-Code"] = rsaEncryptLongPkcs1(opts.enPublicKey, aesKey);

  const plainQuery = serializeQueryParams(params);
  const encryptedQuery = v1AesGcmEncrypt(plainQuery, aesKey);
  const queryString = new URLSearchParams({ encrypt_query: encryptedQuery }).toString();

  let bodyString: string | undefined;
  if (opts.body !== undefined) {
    const rawJson = JSON.stringify(opts.body);
    bodyString = JSON.stringify({
      encrypt_req_body: v1AesGcmEncrypt(rawJson, aesKey),
      req_body_sha256: sha256Hex(rawJson),
    });
  }

  return {
    headers,
    queryString,
    bodyString,
    aesKey,
  };
}

/**
 * Decrypt Security V1 response JSON if `encrypt_resp_body` is present.
 */
export function decryptV1ResponseData<T = unknown>(rawData: unknown, aesKey?: string): T {
  if (
    rawData &&
    typeof rawData === "object" &&
    !Array.isArray(rawData) &&
    "encrypt_resp_body" in rawData &&
    typeof (rawData as Record<string, unknown>).encrypt_resp_body === "string"
  ) {
    if (!aesKey) {
      throw new Error("Encrypted V1 response received but request aesKey is missing");
    }
    const decryptedText = v1AesGcmDecrypt(
      (rawData as Record<string, string>).encrypt_resp_body,
      aesKey,
    );
    return JSON.parse(decryptedText) as T;
  }
  return rawData as T;
}
