import assert from "node:assert/strict";
import crypto from "node:crypto";
import { describe, it } from "node:test";
import {
  normalizePublicKey,
  rsaEncryptLongPkcs1,
  rsaEncryptPkcs1,
  rsaEncryptRawBase64Url,
} from "../src/crypto/rsa.js";
import {
  decryptV1ResponseData,
  generateV1AesKey,
  md5Hex,
  prepareV1Request,
  sha256Hex,
  v1AesGcmDecrypt,
  v1AesGcmEncrypt,
} from "../src/crypto/v1.js";
import {
  buildV2Aad,
  buildV2TokenEnvelope,
  createV2SessionDraft,
  v2AesGcmDecrypt,
  v2AesGcmEncrypt,
} from "../src/crypto/v2.js";
import { mockDecryptLongPkcs1 } from "./rsa_mock_decrypt.js";

function generateTestRsaPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  // Mimic UGOS quirk: SPKI DER wrapped with "BEGIN RSA PUBLIC KEY" header
  const ugosStylePem = publicKey
    .replace("BEGIN PUBLIC KEY", "BEGIN RSA PUBLIC KEY")
    .replace("END PUBLIC KEY", "END RSA PUBLIC KEY");
  return { publicKey, ugosStylePem, privateKey };
}

function decryptLongPkcs1(privateKeyPem: string, base64Cipher: string): string {
  return mockDecryptLongPkcs1(privateKeyPem, base64Cipher, "base64").toString("utf8");
}

describe("RSA helpers", () => {
  it("normalizes UGOS SPKI keys labeled as BEGIN RSA PUBLIC KEY", () => {
    const { ugosStylePem, privateKey } = generateTestRsaPair();
    const keyObj = normalizePublicKey(ugosStylePem);
    assert.equal(keyObj.asymmetricKeyType, "rsa");

    const encrypted = rsaEncryptPkcs1(ugosStylePem, "MyS3cr3tP@ss!");
    const decrypted = decryptLongPkcs1(privateKey, encrypted);
    assert.equal(decrypted, "MyS3cr3tP@ss!");
  });

  it("encrypts long tokens (>245 bytes) using 117-byte blocks matching UGOS V1", () => {
    const { ugosStylePem, privateKey } = generateTestRsaPair();
    const longJwt = `eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.${"a".repeat(260)}.signature_tail_123456`;
    assert.ok(Buffer.byteLength(longJwt, "utf8") > 245);

    const encrypted = rsaEncryptLongPkcs1(ugosStylePem, longJwt);
    const raw = Buffer.from(encrypted, "base64");
    assert.equal(raw.length % 256, 0);
    assert.equal(raw.length / 256, Math.ceil(Buffer.byteLength(longJwt, "utf8") / 117));
    assert.equal(decryptLongPkcs1(privateKey, encrypted), longJwt);
  });
});

describe("Security V1 protocol", () => {
  it("round-trips AES-256-GCM query, body, and response over HTTP", () => {
    const { ugosStylePem, privateKey } = generateTestRsaPair();
    const token = `ug_token_${"x".repeat(280)}`;
    const body = { power_boot: true, time_switches: [{ frequency: [1, 2, 3], time: "02:00", action: "close" }] };

    const prepared = prepareV1Request({
      baseUrl: "http://nas.local:9999",
      token,
      tokenWhere: "header",
      enPublicKey: ugosStylePem,
      params: { mode: 2, filter: "all" },
      body,
    });

    assert.equal(prepared.headers["X-Ugreen-Security-Key"], md5Hex(token));
    assert.equal(decryptLongPkcs1(privateKey, prepared.headers["X-Ugreen-Token"]), token);

    const serverAesKey = decryptLongPkcs1(privateKey, prepared.headers["X-Ugreen-Security-Code"]);
    assert.equal(serverAesKey, prepared.aesKey);
    assert.equal(serverAesKey.length, 32);

    const qsParams = new URLSearchParams(prepared.queryString);
    const encQuery = qsParams.get("encrypt_query");
    assert.ok(encQuery);
    assert.equal(v1AesGcmDecrypt(encQuery, serverAesKey), "mode=2&filter=all");

    const parsedBody = JSON.parse(prepared.bodyString!);
    const decBody = v1AesGcmDecrypt(parsedBody.encrypt_req_body, serverAesKey);
    assert.equal(parsedBody.req_body_sha256, sha256Hex(decBody));
    assert.deepEqual(JSON.parse(decBody), body);

    // Server encrypts response with same aesKey
    const respPayload = { code: 200, msg: "success", data: { ok: true } };
    const encryptedResp = {
      encrypt_resp_body: v1AesGcmEncrypt(JSON.stringify(respPayload), serverAesKey),
    };
    const decResp = decryptV1ResponseData(encryptedResp, prepared.aesKey);
    assert.deepEqual(decResp, respPayload);
  });

  it("skips AES body/query encryption on HTTPS while keeping security headers", () => {
    const { ugosStylePem } = generateTestRsaPair();
    const token = "short_token_123";
    const prepared = prepareV1Request({
      baseUrl: "https://nas.local:9443",
      token,
      tokenWhere: "header",
      enPublicKey: ugosStylePem,
      params: { mode: 3 },
      body: { frequency: 0 },
    });

    assert.equal(prepared.aesKey, undefined);
    assert.equal(prepared.headers["X-Ugreen-Security-Code"], undefined);
    assert.equal(prepared.headers["X-Ugreen-Security-Key"], md5Hex(token));
    assert.ok(prepared.headers["X-Ugreen-Token"]);
    assert.equal(prepared.queryString, "mode=3");
    assert.equal(prepared.bodyString, JSON.stringify({ frequency: 0 }));
  });

  it("places token in encrypted query when tokenWhere is url", () => {
    const { ugosStylePem } = generateTestRsaPair();
    const token = "url_mode_token";
    const prepared = prepareV1Request({
      baseUrl: "http://nas.local:9999",
      token,
      tokenWhere: "url",
      enPublicKey: ugosStylePem,
      params: { a: 1 },
    });

    assert.equal(prepared.headers["X-Ugreen-Token"], undefined);
    const encQuery = new URLSearchParams(prepared.queryString).get("encrypt_query")!;
    const decQuery = v1AesGcmDecrypt(encQuery, prepared.aesKey!);
    assert.equal(decQuery, "a=1&token=url_mode_token");
  });

  it("generates 32-char lowercase hex AES keys", () => {
    const key = generateV1AesKey();
    assert.match(key, /^[0-9a-f]{32}$/);
  });
});

describe("Security V2 protocol helpers", () => {
  it("derives keys via HKDF-SHA512 and round-trips AES-256-GCM with AAD", () => {
    const { ugosStylePem, privateKey } = generateTestRsaPair();
    const draft = createV2SessionDraft(ugosStylePem);

    // Server recovers master key from base64url RSA ciphertext
    const recoveredMasterKey = mockDecryptLongPkcs1(
      privateKey,
      draft.sessionMasterCode,
      "base64url",
    );
    assert.deepEqual(recoveredMasterKey, draft.sessionMasterKey);

    const ts = 1797341553000;
    const aad = buildV2Aad("/ugreen/v1/hardware/power/config", draft.sessionId, ts);
    const enc = v2AesGcmEncrypt(draft.bodyKey, '{"ok":true}', aad);
    assert.equal(v2AesGcmDecrypt(draft.bodyKey, enc, aad), '{"ok":true}');

    assert.throws(() => v2AesGcmDecrypt(draft.bodyKey, enc, "wrong-aad"));

    const envelope = buildV2TokenEnvelope(draft.tokenKey, "my_token", ts);
    const decodedEnv = v2AesGcmDecrypt(draft.tokenKey, envelope);
    const parts = decodedEnv.split("::");
    assert.equal(parts.length, 3);
    assert.equal(parts[1], "my_token");
    assert.equal(parts[2], String(ts));

    // Also verify raw base64url RSA directly
    const rawEnc = rsaEncryptRawBase64Url(ugosStylePem, Buffer.from("hello"));
    assert.ok(rawEnc.length > 0);
  });
});
