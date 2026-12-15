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
import type { PowerConfigData } from "../src/types.js";
import { mockDecryptLongPkcs1 } from "./rsa_mock_decrypt.js";

const execFileAsync = promisify(execFile);

function decryptLongPkcs1(privateKeyPem: string, base64Cipher: string): string {
  return mockDecryptLongPkcs1(privateKeyPem, base64Cipher, "base64").toString("utf8");
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

describe("End-to-end CLI integration against mock UGOS Pro V1 server", () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const ugosPubPem = publicKey
    .replace("BEGIN PUBLIC KEY", "BEGIN RSA PUBLIC KEY")
    .replace("END PUBLIC KEY", "END RSA PUBLIC KEY");
  const validToken = `eyJhbGciOiJSUzI1NiJ9.${"t".repeat(260)}.sig`;
  const expectedPassword = "correct-horse-battery-staple";

  let server: http.Server;
  let baseUrl = "";
  let tmpDir = "";
  let configPath = "";

  // Mutable NAS mock state
  let powerConfig: PowerConfigData;
  let fanMode = 2;
  let cpuFreq = 1;
  let ledStatus = 1;
  let ledBright = 100;
  let buzzerCfg = {
    fan_fault: 1,
    cache_exception: 1,
    system_startup: 1,
    system_shutdown: 1,
    temperature_too_high: 1,
  };
  let zramEnabled = true;
  let actionsLog: string[] = [];

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ugnas-test-"));
    configPath = path.join(tmpDir, "config.json");

    powerConfig = {
      power_boot: false,
      wake_on: true,
      enable_scheduled_power: true,
      time_switches: [{ frequency: [1, 2, 3, 4, 5, 6, 7], time: "02:00", action: "close" }],
      hard_drive_flag: true,
      hard_drive_unit: "M",
      hard_drive_time: 20,
      hard_drive_strategy: 1,
      hard_drive_scope: { excluded_pool_names: [], excluded_disk_devs: [] },
      usb_hard_drive_flag: false,
      usb_hard_drive_unit: "M",
      usb_hard_drive_time: 20,
      usb_hard_drive_strategy: 1,
      usb_hard_drive_scope: { excluded_pool_names: [], excluded_disk_devs: [] },
      enable_hard_drive_sleep_log: true,
    };

    server = http.createServer(async (req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const rawBody = await readBody(req);

      const sendPlain = (obj: unknown, extraHeaders: Record<string, string> = {}) => {
        res.writeHead(200, { "Content-Type": "application/json", ...extraHeaders });
        res.end(JSON.stringify(obj));
      };

      // Unauthenticated routes
      if (url.pathname === "/system/check") {
        return sendPlain({ code: 200, msg: "success", data: { status: 1, model: "DX4600", color: "gray" } });
      }

      if (url.pathname === "/ugreen/v1/verify/check") {
        return sendPlain(
          { code: 200, msg: "success", data: { init_complete: true, model_series: "dxp", product_series: "nasync" } },
          { "X-Rsa-Token": Buffer.from(ugosPubPem, "utf8").toString("base64") },
        );
      }

      if (url.pathname === "/ugreen/v1/verify/login") {
        const body = JSON.parse(rawBody);
        const plainPass = decryptLongPkcs1(privateKey, body.password);
        if (plainPass !== expectedPassword) {
          return sendPlain({ code: 1004, msg: "wrong password", data: {} });
        }
        if (body.username === "otpuser") {
          return sendPlain({
            code: 200,
            msg: "success",
            data: { enable_otp: true, token_id: "otp_tid_999" },
          });
        }
        return sendPlain({
          code: 200,
          msg: "success",
          data: {
            token: validToken,
            token_id: "tid_123",
            auth_type: "header",
            public_key: Buffer.from(ugosPubPem, "utf8").toString("base64"),
            username: body.username,
            model: "DX4600",
            nas_name: "DX4600-MOCK",
          },
        });
      }

      if (url.pathname === "/ugreen/v1/verify/code/login") {
        const body = JSON.parse(rawBody);
        if (body.code !== "123456" || body.token_id !== "otp_tid_999") {
          return sendPlain({ code: 1050, msg: "invalid otp", data: {} });
        }
        return sendPlain({
          code: 200,
          msg: "success",
          data: {
            token: validToken,
            token_id: "tid_otp_ok",
            auth_type: "header",
            public_key: Buffer.from(ugosPubPem, "utf8").toString("base64"),
            username: "otpuser",
            model: "DX4600",
            nas_name: "DX4600-MOCK",
          },
        });
      }

      // Security V1 authenticated route validation
      const secKey = req.headers["x-ugreen-security-key"];
      const encToken = req.headers["x-ugreen-token"];
      const encCode = req.headers["x-ugreen-security-code"];
      if (typeof secKey !== "string" || typeof encToken !== "string" || typeof encCode !== "string") {
        return sendPlain({ code: 1024, msg: "missing v1 security headers", data: {} });
      }
      if (secKey !== md5Hex(validToken)) {
        return sendPlain({ code: 1024, msg: "bad security key", data: {} });
      }
      const decryptedToken = decryptLongPkcs1(privateKey, encToken);
      if (decryptedToken !== validToken) {
        return sendPlain({ code: 1024, msg: "bad token", data: {} });
      }
      const aesKey = decryptLongPkcs1(privateKey, encCode);

      // Decrypt query
      const encQuery = url.searchParams.get("encrypt_query");
      assert.ok(encQuery, `Expected encrypt_query on ${url.pathname}`);
      const queryParams = new URLSearchParams(v1AesGcmDecrypt(encQuery, aesKey));

      // Decrypt JSON body if present
      let bodyJson: Record<string, unknown> | undefined;
      if (rawBody) {
        const envelope = JSON.parse(rawBody) as { encrypt_req_body: string; req_body_sha256: string };
        const plainBody = v1AesGcmDecrypt(envelope.encrypt_req_body, aesKey);
        assert.equal(envelope.req_body_sha256, sha256Hex(plainBody));
        bodyJson = JSON.parse(plainBody);
      }

      const sendEnc = (data: unknown, code = 200, msg = "success") => {
        const plaintext = JSON.stringify({ code, msg, data });
        return sendPlain({ encrypt_resp_body: v1AesGcmEncrypt(plaintext, aesKey) });
      };

      switch (url.pathname) {
        case "/ugreen/v1/verify/is_login":
          return sendEnc({ is_login: true });
        case "/ugreen/v1/user/current/user":
          return sendEnc({ username: "admin", role: "admin", uid: 1000 });
        case "/ugreen/v1/verify/refresh":
          actionsLog.push("refresh");
          return sendEnc({ ok: true });
        case "/ugreen/v1/verify/logout":
          actionsLog.push("logout");
          return sendEnc({ ok: true });
        case "/ugreen/v1/sysinfo/machine/common":
          return sendEnc({
            common: {
              nas_name: "DX4600-MOCK",
              model: "DX4600",
              serial: "SN12345",
              color: "gray",
              mac: ["aa:bb:cc:dd:ee:ff"],
              system_version: "1.22.1.0022",
              run_time: 7260,
              last_turn_on_time: "2026-12-15 18:00:00",
              last_turn_on_timestamp: 1797328800,
            },
            hardware: {
              cpu: [{ model: "Intel N5105", ghz: 2900, core: 4, thread: 4, temperature: 41 }],
              mem: [{ manufacturer: "Kingston", model: "8G", size: 8589934592, mhz: "2667 MHz", is_ecc: false }],
              net: [{ label: "LAN1", model: "eth0", ip: "192.0.2.10", mac: "aa:bb:cc:dd:ee:ff", speed: 2500, duplex: "full", mtu: 1500, mask: "255.255.255.0" }],
            },
          });
        case "/ugreen/v1/sysinfo/storage/info":
          return sendEnc({
            volumes: [{ label: "存储空间1", total: 8e12, used: 1.5e12, for_pool: "存储池1" }],
            pools: [{ label: "存储池1", level: "basic", disks: [{ name: "/dev/sda", slot: "ata1", size: 8e12, status: 0, disk_type: 0 }] }],
            disks: [{ name: "sda", slot: "ata1", model: "ST8000", size: 8e12, status: 1, temperature: 31, used_for: "存储池1", label: "硬盘1", brand: "Seagate" }],
          });
        case "/ugreen/v1/storage/volume/list":
          return sendEnc({
            result: [{ name: "volume1", label: "存储空间1", device: "/dev/mapper/v1", filesystem: "ext4", uuid: "u1", health: 0, hostname: "DX4600-MOCK", total: 8e12, used: 1.5e12, available: 6.5e12, mntpath: "/volume1", poolname: "pool1", status: 0, describe: "backup" }],
          });
        case "/ugreen/v1/taskmgr/stat/get_all":
          return sendEnc({
            overview: {
              cpu: [{ time: 1797341553, used_percent: 3.5, temp: 41 }],
              mem: [{ time: 1797341553, used_percent: 25.0 }],
              net: [{ time: 1797341553, send_rate: 102400, recv_rate: 204800 }],
              disk: [{ time: 1797341553, read_rate: 0, write_rate: 0, used_percent: 1 }],
              volume: [{ time: 1797341553, read_rate: 0, write_rate: 0, used_percent: 1 }],
              cpu_fan: [],
              device_fan: [{ speed: 850, status: 1 }],
            },
            mem: { series: [{ time: 1797341553, used_percent: 25.0 }], structure: { total: 8e9, used: 2e9, free: 1e9, share: 1e8, cache: 5e9 } },
            net: { series: [] },
            disk: { series: [] },
            volume: { series: [] },
            timestamp: 1797341553,
            duration: 5,
          });
        case "/ugreen/v1/taskmgr/stat/overview":
          return sendEnc({ device_fan: [{ speed: 850, status: 1 }] });
        case "/ugreen/v1/taskmgr/processes":
          return sendEnc({ list: [{ pid: 4242, name: "dockerd", status: "running", can_be_operated: true, consume: { cpu_used_percent: 1.2, mem_used_percent: 2.4 } }] });
        case "/ugreen/v1/taskmgr/services":
          return sendEnc({ list: [{ appid: "com.ugreen.docker", name: "Docker", can_be_operated: true, consume: { cpu_used_percent: 0.5, mem_used_percent: 1.5, net_send_speed: 0, net_recv_speed: 0 } }] });
        case "/ugreen/v1/hardware/power/config":
          return sendEnc(powerConfig);
        case "/ugreen/v1/hardware/power/start":
          powerConfig = { ...powerConfig, ...(bodyJson as Partial<PowerConfigData>) };
          return sendEnc({ ok: true });
        case "/ugreen/v1/desktop/reboot":
          actionsLog.push("reboot");
          return sendEnc({ ok: true });
        case "/ugreen/v1/desktop/poweroff":
          actionsLog.push("poweroff");
          return sendEnc({ ok: true });
        case "/ugreen/v1/hardware/fan/config":
          return sendEnc({ mode: fanMode, support_custom: false, has_sys_fan: false, has_cpu_fan: false });
        case "/ugreen/v1/hardware/fan/start":
          fanMode = Number(queryParams.get("mode"));
          return sendEnc({ ok: true });
        case "/ugreen/v1/hardware/cpu/config":
          return sendEnc({ frequency: cpuFreq, isSupport: 1 });
        case "/ugreen/v1/hardware/cpu/frequency":
          cpuFreq = Number(bodyJson?.frequency);
          return sendEnc({ ok: true });
        case "/ugreen/v1/hardware/led/config":
          return sendEnc({
            mode: "plan",
            model: "DX4600",
            status: ledStatus,
            info: [
              { days: [7, 6], timeConfig: [{ time: [], bright: ledBright }] },
              { days: [1, 2, 3, 4, 5], timeConfig: [{ time: [], bright: ledBright }] },
            ],
          });
        case "/ugreen/v1/hardware/led/start": {
          ledStatus = 1;
          const info = bodyJson?.info as Array<{ timeConfig: Array<{ bright: number }> }> | undefined;
          if (info && info.length > 0) {
            ledBright = info[0].timeConfig[0].bright;
          }
          return sendEnc({ ok: true });
        }
        case "/ugreen/v1/hardware/led/stop":
          ledStatus = 0;
          return sendEnc({ ok: true });
        case "/ugreen/v1/hardware/buzzer/config":
          return sendEnc(buzzerCfg);
        case "/ugreen/v1/hardware/buzzer/start":
          buzzerCfg = { ...buzzerCfg, ...(bodyJson as typeof buzzerCfg) };
          return sendEnc({ ok: true });
        case "/ugreen/v1/hardware/buzzer/mute":
          actionsLog.push("buzzer_mute");
          return sendEnc({ ok: true });
        case "/ugreen/v1/hardware/zram/config":
          return sendEnc({ enable: zramEnabled });
        case "/ugreen/v1/hardware/zram/start":
          zramEnabled = true;
          return sendEnc({ ok: true });
        case "/ugreen/v1/hardware/zram/stop":
          zramEnabled = false;
          return sendEnc({ ok: true });
        case "/ugreen/v1/hardware/ups/config":
          return sendEnc({ status: false, type: 0, usb_ups_connected: false, snmp_ups_connected: false, nut_ups_connected: false });
        default:
          return sendEnc({}, 404, `unknown route ${url.pathname}`);
      }
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function runCli(args: string[]) {
    const cliJs = path.resolve("dist/cli.js");
    return execFileAsync(process.execPath, [cliJs, ...args], {
      env: { ...process.env, UGNAS_CONFIG_PATH: configPath, NO_COLOR: "1" },
    });
  }

  it("pings, logs in (standard & 2FA), checks status/storage/ps/services, manages power schedules & hardware", async () => {
    // 1. Ping unauthenticated
    const ping = await runCli(["ping", "--host", baseUrl, "--json"]);
    assert.equal(JSON.parse(ping.stdout).model, "DX4600");

    // 2. Login with 2FA on secondary profile
    const otpLogin = await runCli([
      "login",
      "--profile",
      "otp",
      "--host",
      baseUrl,
      "-u",
      "otpuser",
      "-p",
      expectedPassword,
      "--otp",
      "123456",
      "--json",
    ]);
    assert.equal(JSON.parse(otpLogin.stdout).ok, true);

    // 3. Login primary profile
    const login = await runCli([
      "login",
      "--host",
      baseUrl,
      "-u",
      "admin",
      "-p",
      expectedPassword,
      "--json",
    ]);
    const loginData = JSON.parse(login.stdout);
    assert.equal(loginData.ok, true);
    assert.equal(loginData.mac, "aa:bb:cc:dd:ee:ff");

    // 4. Verify config file mode is 0600
    const mode = fs.statSync(configPath).mode & 0o777;
    assert.equal(mode, 0o600);

    // 5. whoami, status, storage, ps, services
    const whoami = await runCli(["whoami", "--json"]);
    assert.equal(JSON.parse(whoami.stdout).userInfo.username, "admin");

    const status = await runCli(["status", "--json"]);
    assert.equal(JSON.parse(status.stdout).machine.common.nas_name, "DX4600-MOCK");

    const storage = await runCli(["storage", "--json"]);
    assert.equal(JSON.parse(storage.stdout).volumes[0].name, "volume1");

    const ps = await runCli(["ps", "--json"]);
    assert.equal(JSON.parse(ps.stdout).list[0].pid, 4242);

    const services = await runCli(["services", "--json"]);
    assert.equal(JSON.parse(services.stdout).list[0].appid, "com.ugreen.docker");

    // 6. Scheduled power CRUD
    const schedAdd = await runCli([
      "power",
      "schedule",
      "add",
      "--action",
      "on",
      "--time",
      "08:00",
      "--days",
      "mon-fri",
      "--json",
    ]);
    const schedAfterAdd = JSON.parse(schedAdd.stdout);
    assert.equal(schedAfterAdd.time_switches.length, 2);
    assert.deepEqual(schedAfterAdd.time_switches[1], {
      action: "open",
      time: "08:00",
      frequency: [1, 2, 3, 4, 5],
    });
    // Auto-enabled power_boot when adding an "open" rule!
    assert.equal(powerConfig.power_boot, true);

    // Conflict rejection
    await assert.rejects(() =>
      runCli(["power", "schedule", "add", "-a", "off", "-t", "08:00", "-d", "wed"]),
    );

    // Edit rule 2
    const schedEdit = await runCli([
      "power",
      "schedule",
      "edit",
      "2",
      "--time",
      "09:30",
      "--days",
      "weekend",
      "--json",
    ]);
    assert.deepEqual(JSON.parse(schedEdit.stdout).time_switches[1], {
      action: "open",
      time: "09:30",
      frequency: [6, 7],
    });

    // Disable & re-enable scheduled power
    const schedDis = await runCli(["power", "schedule", "disable", "--json"]);
    assert.equal(JSON.parse(schedDis.stdout).enable_scheduled_power, false);
    const schedEn = await runCli(["power", "schedule", "enable", "--json"]);
    assert.equal(JSON.parse(schedEn.stdout).enable_scheduled_power, true);

    // Remove rule 2
    const schedRm = await runCli(["power", "schedule", "rm", "2", "--json"]);
    assert.equal(JSON.parse(schedRm.stdout).time_switches.length, 1);

    // power set (preserves time_switches)
    const powerSet = await runCli([
      "power",
      "set",
      "--disk-sleep-time",
      "1h",
      "--disk-wake",
      "rw",
      "--json",
    ]);
    const powerSetJson = JSON.parse(powerSet.stdout);
    assert.equal(powerSetJson.hard_drive_time, 1);
    assert.equal(powerSetJson.hard_drive_unit, "H");
    assert.equal(powerSetJson.hard_drive_strategy, 2);
    assert.equal(powerSetJson.time_switches.length, 1);

    // 7. Hardware controls: fan, cpu, led, buzzer, zram, ups
    const fanSet = await runCli(["fan", "set", "full", "--json"]);
    assert.equal(JSON.parse(fanSet.stdout).config.mode, 3);

    const cpuSet = await runCli(["cpu", "set", "performance", "--json"]);
    assert.equal(JSON.parse(cpuSet.stdout).config.frequency, 0);

    const ledOn = await runCli(["led", "on", "--brightness", "60", "--json"]);
    assert.equal(JSON.parse(ledOn.stdout).config.info[0].timeConfig[0].bright, 60);
    await runCli(["led", "off", "--json"]);
    assert.equal(ledStatus, 0);

    const buzzerSet = await runCli(["buzzer", "set", "--startup", "off", "--json"]);
    assert.equal(JSON.parse(buzzerSet.stdout).config.system_startup, 0);
    await runCli(["buzzer", "mute", "--json"]);
    assert.ok(actionsLog.includes("buzzer_mute"));

    const zramDis = await runCli(["zram", "disable", "--yes", "--json"]);
    assert.equal(JSON.parse(zramDis.stdout).enable, false);
    const zramEn = await runCli(["zram", "enable", "--json"]);
    assert.equal(JSON.parse(zramEn.stdout).enable, true);

    const ups = await runCli(["ups", "--json"]);
    assert.equal(JSON.parse(ups.stdout).usb_ups_connected, false);

    // 8. Reboot, poweroff, refresh, logout
    await runCli(["power", "reboot", "--yes", "--json"]);
    await runCli(["power", "off", "--yes", "--json"]);
    await runCli(["refresh", "--json"]);
    await runCli(["logout", "--json"]);
    assert.deepEqual(actionsLog.slice(-4), ["reboot", "poweroff", "refresh", "logout"]);
  });
});
