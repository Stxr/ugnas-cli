import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { promisify } from "node:util";
import { md5Hex, sha256Hex, v1AesGcmDecrypt, v1AesGcmEncrypt } from "../src/crypto/v1.js";
import { mockDecryptLongPkcs1 } from "./rsa_mock_decrypt.js";

const execFileAsync = promisify(execFile);

function readRawBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

describe("ugnas fs HTTP file transfer & management integration", () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const ugosPubPem = publicKey
    .replace("BEGIN PUBLIC KEY", "BEGIN RSA PUBLIC KEY")
    .replace("END PUBLIC KEY", "END RSA PUBLIC KEY");
  const validToken = `ug_fs_token_${"z".repeat(250)}`;

  let server: http.Server;
  let baseUrl = "";
  let tmpDir = "";
  let configPath = "";

  // In-memory mock NAS filesystem
  const storedFiles = new Map<string, Buffer>();
  const partialUploads = new Map<string, Buffer>();
  const ops: string[] = [];

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ugnas-fs-test-"));
    configPath = path.join(tmpDir, "config.json");

    server = http.createServer(async (req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const rawBuf = await readRawBody(req);

      const sendPlain = (obj: unknown, extraHeaders: Record<string, string> = {}) => {
        res.writeHead(200, { "Content-Type": "application/json", ...extraHeaders });
        res.end(JSON.stringify(obj));
      };

      // Validate token headers on all /ugreen/ endpoints
      const secKey = req.headers["x-ugreen-security-key"];
      const encToken = req.headers["x-ugreen-token"];
      if (typeof secKey !== "string" || typeof encToken !== "string") {
        return sendPlain({ code: 1024, msg: "missing auth headers", data: {} });
      }
      assert.equal(secKey, md5Hex(validToken));
      const decTok = mockDecryptLongPkcs1(privateKey, encToken, "base64").toString("utf8");
      assert.equal(decTok, validToken);

      // Whitelisted streaming upload (NO X-Ugreen-Security-Code / encrypt_query)
      if (url.pathname === "/ugreen/v1/filemgr/fileUploadV2") {
        assert.equal(req.headers["x-ugreen-security-code"], undefined);
        const ugParam = JSON.parse(String(req.headers["ug-param"] || "{}"));
        const dir = decodeURIComponent(ugParam.dir);
        const name = decodeURIComponent(ugParam.file_name);
        const fullPath = `${dir}/${name}`;
        const prev = ugParam.begin_size > 0 ? (partialUploads.get(ugParam.uuid) ?? Buffer.alloc(0)) : Buffer.alloc(0);
        const combined = Buffer.concat([prev, rawBuf]);
        assert.equal(combined.length, ugParam.size);
        storedFiles.set(fullPath, combined);
        partialUploads.delete(ugParam.uuid);
        ops.push(`upload:${fullPath}:begin=${ugParam.begin_size}`);
        return sendPlain({ code: 200, msg: "success", data: { path: fullPath } });
      }

      // Whitelisted streaming download
      if (url.pathname === "/ugreen/v2/filemgr/downloadFile") {
        const dlToken = url.searchParams.get("token") || "";
        const targetPath = Buffer.from(dlToken, "base64url").toString("utf8");
        const content = storedFiles.get(targetPath);
        if (!content) {
          res.writeHead(404);
          res.end("not found");
          return;
        }
        const fname = path.posix.basename(targetPath);
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": String(content.length),
          "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(fname)}`,
        });
        res.end(content);
        return;
      }

      // Standard V1 encrypted JSON routes
      const encCode = req.headers["x-ugreen-security-code"];
      assert.equal(typeof encCode, "string");
      const aesKey = mockDecryptLongPkcs1(privateKey, encCode as string, "base64").toString("utf8");
      const encQuery = url.searchParams.get("encrypt_query")!;
      const queryParams = new URLSearchParams(v1AesGcmDecrypt(encQuery, aesKey));

      let bodyJson: Record<string, unknown> | undefined;
      if (rawBuf.length > 0) {
        const env = JSON.parse(rawBuf.toString("utf8")) as { encrypt_req_body: string; req_body_sha256: string };
        const plain = v1AesGcmDecrypt(env.encrypt_req_body, aesKey);
        assert.equal(env.req_body_sha256, sha256Hex(plain));
        bodyJson = JSON.parse(plain);
      }

      const sendEnc = (data: unknown, code = 200, msg = "success") => {
        const text = JSON.stringify({ code, msg, data });
        sendPlain({ encrypt_resp_body: v1AesGcmEncrypt(text, aesKey) });
      };

      switch (url.pathname) {
        case "/ugreen/v1/filemgr/getShareList":
          return sendEnc({
            result: [
              { id: 1, path: "/volume2/share", name: "share", filesystem: "ext4", owner: "root", ctime: 1700000000, mtime: 1700000000, permission_mask: 7, is_mount: true },
            ],
          });
        case "/ugreen/v2/filemgr/getDirFileListV2": {
          const dir = String(bodyJson?.path || "");
          const files = [...storedFiles.entries()]
            .filter(([p]) => path.posix.dirname(p) === dir)
            .map(([p, buf]) => ({
              path: p,
              name: path.posix.basename(p),
              size: buf.length,
              file_type: 0,
              ctime: 1700000000,
              mtime: 1700000000,
            }));
          return sendEnc({ status: 0, right_files: { status: 0, total: files.length, top_path: dir, files } });
        }
        case "/ugreen/v1/filemgr/getPathFreeSize":
          return sendEnc({ result: 123456789012 });
        case "/ugreen/v1/filemgr/getUpdateTmpInfo": {
          const uuid = queryParams.get("uuid") || "";
          const buf = partialUploads.get(uuid);
          return sendEnc({ result: buf ? buf.length : 0 });
        }
        case "/ugreen/v2/filemgr/createFolder":
          ops.push(`mkdir:${bodyJson?.path}`);
          return sendEnc({ path: bodyJson?.path });
        case "/ugreen/v2/filemgr/rename":
          ops.push(`rename:${bodyJson?.path}->${bodyJson?.new_name}`);
          return sendEnc({ path: `${path.posix.dirname(String(bodyJson?.path))}/${bodyJson?.new_name}` });
        case "/ugreen/v2/filemgr/cpOrMvPath":
          ops.push(`${bodyJson?.type ? "mv" : "cp"}:${JSON.stringify(bodyJson?.src)}->${bodyJson?.dst}`);
          return sendEnc({ ok: true });
        case "/ugreen/v2/filemgr/delPaths": {
          const paths = (bodyJson?.paths as string[]) || [];
          for (const p of paths) storedFiles.delete(p);
          ops.push(`rm:${paths.join(",")}:forever=${bodyJson?.forever}`);
          return sendEnc({ ok: true });
        }
        case "/ugreen/v2/filemgr/addPathsTask": {
          const paths = bodyJson?.paths as Array<{ path: string }>;
          return sendEnc({ result: Buffer.from(paths[0].path, "utf8").toString("base64url") });
        }
        case "/ugreen/v2/filemgr/getDownloadToken":
          return sendEnc({ dl_token: queryParams.get("task_uuid") });
        default:
          return sendEnc({}, 404, `unknown ${url.pathname}`);
      }
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    baseUrl = `http://127.0.0.1:${addr.port}`;

    // Write pre-authenticated profile config
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        version: 1,
        defaultProfile: "default",
        clientId: "test-client",
        profiles: {
          default: {
            name: "default",
            host: baseUrl,
            username: "testuser",
            token: validToken,
            tokenId: "tid",
            tokenWhere: "header",
            enPublicKey: ugosPubPem,
          },
        },
      }),
      { mode: 0o600 },
    );
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function runCli(args: string[]) {
    return execFileAsync(process.execPath, [path.resolve("dist/cli.js"), ...args], {
      env: { ...process.env, UGNAS_CONFIG_PATH: configPath, NO_COLOR: "1" },
    });
  }

  it("uploads (fresh & resumed), lists, downloads with byte integrity, renames, moves, copies, and deletes", async () => {
    // 1. shares & df
    const shares = JSON.parse((await runCli(["fs", "shares", "--json"])).stdout);
    assert.equal(shares[0].path, "/volume2/share");

    const df = JSON.parse((await runCli(["fs", "df", "/volume2/share", "--json"])).stdout);
    assert.equal(df.freeBytes, 123456789012);

    // 2. Upload a 256 KB random file
    const payload = crypto.randomBytes(256 * 1024);
    const localSrc = path.join(tmpDir, "sample.bin");
    fs.writeFileSync(localSrc, payload);

    const up = JSON.parse((await runCli(["fs", "upload", localSrc, "/volume2/share", "--json"])).stdout);
    assert.equal(up.ok, true);
    assert.equal(up.remotePath, "/volume2/share/sample.bin");
    assert.equal(up.bytes, payload.length);

    // 3. List dir
    const ls = JSON.parse((await runCli(["fs", "ls", "/volume2/share", "--json"])).stdout);
    assert.equal(ls.total, 1);
    assert.equal(ls.files[0].name, "sample.bin");

    // 4. Download into a directory -> resolves filename from Content-Disposition & matches SHA-256!
    const dlDir = path.join(tmpDir, "downloads");
    fs.mkdirSync(dlDir);
    const dl = JSON.parse((await runCli(["fs", "download", "/volume2/share/sample.bin", dlDir, "--json"])).stdout);
    assert.equal(dl.localPath, path.join(dlDir, "sample.bin"));
    const downloadedBuf = fs.readFileSync(dl.localPath);
    assert.equal(
      crypto.createHash("sha256").update(downloadedBuf).digest("hex"),
      crypto.createHash("sha256").update(payload).digest("hex"),
    );

    // 5. Resumable upload (pre-seed first 100 KB on mock server)
    const resumeSrc = path.join(tmpDir, "resume.bin");
    const resumePayload = crypto.randomBytes(200 * 1024);
    fs.writeFileSync(resumeSrc, resumePayload);
    const stat = fs.statSync(resumeSrc);
    const resumeUuid = md5Hex(`/volume2/share::resume.bin::${stat.size}::${Math.floor(stat.mtimeMs / 1000)}`);
    partialUploads.set(resumeUuid, resumePayload.subarray(0, 100 * 1024));

    const upResume = JSON.parse(
      (await runCli(["fs", "upload", resumeSrc, "/volume2/share", "--resume", "--json"])).stdout,
    );
    assert.equal(upResume.resumedFrom, 100 * 1024);
    assert.equal(upResume.bytes, 100 * 1024);
    assert.deepEqual(storedFiles.get("/volume2/share/resume.bin"), resumePayload);

    // 6. mkdir, rename, cp, mv, rm
    await runCli(["fs", "mkdir", "/volume2/share/sub", "--json"]);
    await runCli(["fs", "rename", "/volume2/share/sample.bin", "renamed.bin", "--json"]);
    await runCli(["fs", "cp", "/volume2/share/renamed.bin", "/volume2/share/sub", "--json"]);
    await runCli(["fs", "mv", "/volume2/share/renamed.bin", "/volume2/share/sub", "--json"]);
    await runCli(["fs", "rm", "/volume2/share/sample.bin", "/volume2/share/resume.bin", "--forever", "--yes", "--json"]);

    assert.ok(ops.includes("mkdir:/volume2/share/sub"));
    assert.ok(ops.includes("rename:/volume2/share/sample.bin->renamed.bin"));
    assert.ok(ops.includes("rm:/volume2/share/sample.bin,/volume2/share/resume.bin:forever=true"));
  });
});
