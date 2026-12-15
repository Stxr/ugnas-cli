import os from "node:os";
import { rsaEncryptPkcs1 } from "../crypto/rsa.js";
import { decryptV1ResponseData, prepareV1Request } from "../crypto/v1.js";
import type {
  BuzzerConfigData,
  CpuConfigData,
  FanConfigData,
  LedConfigData,
  LoginResponseData,
  MachineCommonData,
  PowerConfigData,
  PowerStartPayload,
  PowerTimeSwitch,
  StorageInfoData,
  StorageVolumeItem,
  SystemCheckData,
  TaskmgrProcessRaw,
  TaskmgrStatAllData,
  TokenWhere,
  UgosApiResponse,
  UpsConfigData,
  VerifyCheckData,
  ZramConfigData,
} from "../types.js";
import { getHeaderValue, normalizeBaseUrl, sendHttpRequest } from "./http.js";

export class UgosApiError extends Error {
  readonly code: number;
  readonly httpStatus: number;
  readonly endpoint: string;
  readonly raw?: unknown;

  constructor(message: string, code: number, httpStatus: number, endpoint: string, raw?: unknown) {
    super(message);
    this.name = "UgosApiError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.endpoint = endpoint;
    this.raw = raw;
  }
}

export interface UgosClientConfig {
  host: string;
  token?: string;
  tokenId?: string;
  tokenWhere?: TokenWhere;
  enPublicKey?: string;
  clientId?: string;
  insecure?: boolean;
  language?: string;
  timeoutMs?: number;
}

export interface LoginOptions {
  username: string;
  password: string;
  keepalive?: boolean;
  otp?: boolean;
}

export interface LoginResult {
  needOtp: boolean;
  needForceOtp: boolean;
  token?: string;
  tokenId?: string;
  tokenWhere: TokenWhere;
  enPublicKey?: string;
  urgentEmail?: string;
  raw: LoginResponseData;
}

export class UgosClient {
  readonly baseUrl: string;
  token?: string;
  tokenId?: string;
  tokenWhere: TokenWhere;
  enPublicKey?: string;
  readonly clientId: string;
  readonly insecure: boolean;
  readonly language: string;
  readonly timeoutMs: number;

  constructor(cfg: UgosClientConfig) {
    this.baseUrl = normalizeBaseUrl(cfg.host);
    this.token = cfg.token;
    this.tokenId = cfg.tokenId;
    this.tokenWhere = cfg.tokenWhere ?? "header";
    this.enPublicKey = cfg.enPublicKey;
    this.clientId = cfg.clientId ?? "ugnas-cli";
    this.insecure = Boolean(cfg.insecure);
    this.language = cfg.language ?? "zh-CN";
    this.timeoutMs = cfg.timeoutMs ?? 15_000;
  }

  private baseHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      "UG-Agent": "PC/WEB",
      "Client-Id": this.clientId,
      "Client-Version": "80752",
      "Client-Version-Str": "1.22.0",
      "Cache-Control": "no-cache",
      "X-Specify-Language": this.language,
      ...(extra ?? {}),
    };
  }

  /**
   * Unauthenticated device probe (`/system/check`).
   */
  async ping(): Promise<SystemCheckData> {
    const endpoint = "/system/check";
    const res = await sendHttpRequest({
      method: "GET",
      url: `${this.baseUrl}${endpoint}`,
      headers: this.baseHeaders(),
      timeoutMs: this.timeoutMs,
      insecure: this.insecure,
    });
    const parsed = res.json<UgosApiResponse<SystemCheckData>>();
    if (parsed.code !== 200) {
      throw new UgosApiError(parsed.msg || "Ping failed", parsed.code, res.status, endpoint, parsed);
    }
    return parsed.data;
  }

  /**
   * Step 1 of login: fetch user-specific RSA public key from `X-Rsa-Token` header.
   */
  async verifyCheck(username: string): Promise<{ publicKeyPem: string; data: VerifyCheckData }> {
    const endpoint = "/ugreen/v1/verify/check";
    const res = await sendHttpRequest({
      method: "POST",
      url: `${this.baseUrl}${endpoint}`,
      headers: this.baseHeaders(),
      body: JSON.stringify({ username }),
      timeoutMs: this.timeoutMs,
      insecure: this.insecure,
    });
    const parsed = res.json<UgosApiResponse<VerifyCheckData>>();
    if (parsed.code && Number(parsed.code) !== 200) {
      throw new UgosApiError(
        parsed.msg || "verify/check failed",
        Number(parsed.code),
        res.status,
        endpoint,
        parsed,
      );
    }
    const rsaHeader = getHeaderValue(res.headers, "x-rsa-token");
    if (!rsaHeader) {
      throw new UgosApiError(
        "Missing X-Rsa-Token header from /ugreen/v1/verify/check",
        res.status,
        res.status,
        endpoint,
        parsed,
      );
    }
    const publicKeyPem = Buffer.from(rsaHeader, "base64").toString("utf8");
    return { publicKeyPem, data: parsed.data };
  }

  /**
   * Step 2 of login: encrypt password with RSA PKCS#1 v1.5 and submit `/ugreen/v1/verify/login`.
   */
  async login(opts: LoginOptions): Promise<LoginResult> {
    const { publicKeyPem } = await this.verifyCheck(opts.username);
    const encryptedPassword = rsaEncryptPkcs1(publicKeyPem, opts.password);

    const endpoint = "/ugreen/v1/verify/login";
    const res = await sendHttpRequest({
      method: "POST",
      url: `${this.baseUrl}${endpoint}`,
      headers: this.baseHeaders({ "UG-Client-Id": this.clientId }),
      body: JSON.stringify({
        username: opts.username,
        password: encryptedPassword,
        keepalive: opts.keepalive ?? true,
        otp: opts.otp ?? true,
        is_simple: false,
        support_force_otp: true,
      }),
      timeoutMs: this.timeoutMs,
      insecure: this.insecure,
    });

    const parsed = res.json<UgosApiResponse<LoginResponseData>>();
    if (Number(parsed.code) !== 200) {
      throw new UgosApiError(
        parsed.msg || `Login failed (code ${parsed.code})`,
        Number(parsed.code),
        res.status,
        endpoint,
        parsed,
      );
    }

    return this.applyLoginPayload(parsed.data);
  }

  /**
   * Step 2b (optional): complete 2FA verification (type 1 = TOTP app, type 2 = email).
   */
  async verifyTwoFactor(opts: {
    code: string;
    tokenId: string;
    type?: 1 | 2;
    trust?: boolean;
  }): Promise<LoginResult> {
    const endpoint = "/ugreen/v1/verify/code/login";
    const res = await sendHttpRequest({
      method: "POST",
      url: `${this.baseUrl}${endpoint}`,
      headers: this.baseHeaders({ "UG-Client-Id": this.clientId }),
      body: JSON.stringify({
        code: opts.code,
        type: opts.type ?? 1,
        token_id: opts.tokenId,
        trust: opts.trust ?? true,
        trust_info: {
          client_type: "web",
          system: os.platform(),
          dev_name: os.hostname(),
        },
      }),
      timeoutMs: this.timeoutMs,
      insecure: this.insecure,
    });

    const parsed = res.json<UgosApiResponse<LoginResponseData>>();
    if (Number(parsed.code) !== 200) {
      throw new UgosApiError(
        parsed.msg || `2FA login failed (code ${parsed.code})`,
        Number(parsed.code),
        res.status,
        endpoint,
        parsed,
      );
    }

    return this.applyLoginPayload(parsed.data);
  }

  private applyLoginPayload(data: LoginResponseData): LoginResult {
    const token = data.token || data.api_token;
    const tokenWhere: TokenWhere =
      data.token_where === "header" || data.auth_type === "header" ? "header" : "url";
    const enPublicKey = data.public_key
      ? Buffer.from(data.public_key, "base64").toString("utf8")
      : undefined;

    if (token) {
      this.token = token;
      this.tokenId = data.token_id;
      this.tokenWhere = tokenWhere;
      if (enPublicKey) {
        this.enPublicKey = enPublicKey;
      }
    }

    return {
      needOtp: Boolean(data.enable_otp) && !token,
      needForceOtp: Boolean(data.enable_force_otp) && !token,
      token,
      tokenId: data.token_id,
      tokenWhere,
      enPublicKey,
      urgentEmail: data.urgent_email,
      raw: data,
    };
  }

  /**
   * Core authenticated request using UGOS Security V1 (auto HTTP AES-256-GCM vs HTTPS headers-only).
   */
  async request<T = unknown>(
    method: "GET" | "POST" | "PUT" | "DELETE",
    apiPath: string,
    opts?: {
      params?: Record<string, string | number | boolean | undefined>;
      body?: unknown;
      headers?: Record<string, string>;
      timeoutMs?: number;
    },
  ): Promise<T> {
    if (!this.token || !this.enPublicKey) {
      throw new Error("Not authenticated. Please run `ugnas login` first.");
    }

    const normalizedPath = apiPath.startsWith("/ugreen/")
      ? apiPath
      : apiPath.startsWith("/")
        ? `/ugreen${apiPath}`
        : `/ugreen/${apiPath}`;

    const prepared = prepareV1Request({
      baseUrl: this.baseUrl,
      token: this.token,
      tokenWhere: this.tokenWhere,
      enPublicKey: this.enPublicKey,
      params: opts?.params,
      body: opts?.body,
      headers: this.baseHeaders(opts?.headers),
    });

    const url = prepared.queryString
      ? `${this.baseUrl}${normalizedPath}?${prepared.queryString}`
      : `${this.baseUrl}${normalizedPath}`;

    const res = await sendHttpRequest({
      method,
      url,
      headers: prepared.headers,
      body: prepared.bodyString,
      timeoutMs: opts?.timeoutMs ?? this.timeoutMs,
      insecure: this.insecure,
    });

    const rawJson = res.json<unknown>();
    const decrypted = decryptV1ResponseData<UgosApiResponse<T>>(rawJson, prepared.aesKey);

    if (decrypted && typeof decrypted === "object" && "code" in decrypted) {
      const code = Number(decrypted.code);
      if (code !== 200) {
        const hint =
          [401, 1002, 1024].includes(code)
            ? " (session expired — run `ugnas login` again)"
            : "";
        throw new UgosApiError(
          `${decrypted.msg || `API error code ${code}`}${hint}`,
          code,
          res.status,
          normalizedPath,
          decrypted,
        );
      }
      return decrypted.data;
    }

    return decrypted as unknown as T;
  }

  // ==================== Auth & Session ====================

  async isLogin(): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>("GET", "v1/verify/is_login");
  }

  async getCurrentUser(): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>("GET", "v1/user/current/user");
  }

  async refreshToken(): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>("PUT", "v1/verify/refresh");
  }

  async logout(): Promise<unknown> {
    return this.request("PUT", "v1/verify/logout", { timeoutMs: 5000 });
  }

  // ==================== System Status & Storage ====================

  async getMachineCommon(): Promise<MachineCommonData> {
    return this.request<MachineCommonData>("GET", "v1/sysinfo/machine/common", {
      headers: { "Api-Version": "2" },
    });
  }

  async getStorageInfo(): Promise<StorageInfoData> {
    return this.request<StorageInfoData>("GET", "v1/sysinfo/storage/info");
  }

  async getVolumeList(): Promise<{ result: StorageVolumeItem[] }> {
    return this.request<{ result: StorageVolumeItem[] }>("GET", "v1/storage/volume/list");
  }

  async getTaskmgrStatAll(): Promise<TaskmgrStatAllData> {
    return this.request<TaskmgrStatAllData>("GET", "v1/taskmgr/stat/get_all");
  }

  async getTaskmgrOverview(): Promise<TaskmgrStatAllData["overview"]> {
    return this.request<TaskmgrStatAllData["overview"]>("GET", "v1/taskmgr/stat/overview");
  }

  async getProcesses(): Promise<{ list: TaskmgrProcessRaw[]; total_consume?: unknown }> {
    return this.request("GET", "v1/taskmgr/processes");
  }

  async stopProcess(pid: number, name: string): Promise<unknown> {
    return this.request("POST", "v1/taskmgr/processes/stop", { body: { pid, name } });
  }

  async restartProcess(pid: number): Promise<unknown> {
    return this.request("POST", `v1/taskmgr/processes/${pid}/restart`, { body: {} });
  }

  async getServices(): Promise<{ list: TaskmgrProcessRaw[]; total_consume?: unknown }> {
    return this.request("GET", "v1/taskmgr/services");
  }

  async restartService(appId: string): Promise<unknown> {
    return this.request("POST", `v1/taskmgr/services/${encodeURIComponent(appId)}/restart`, {
      body: {},
      timeoutMs: 30_000,
    });
  }

  async stopService(appId: string): Promise<unknown> {
    return this.request("POST", `v1/taskmgr/services/${encodeURIComponent(appId)}/stop`, {
      body: {},
      timeoutMs: 30_000,
    });
  }

  // ==================== Power & Scheduled Power ====================

  async getPowerConfig(): Promise<PowerConfigData> {
    return this.request<PowerConfigData>("GET", "v1/hardware/power/config");
  }

  async setPowerConfig(payload: PowerStartPayload): Promise<unknown> {
    return this.request("POST", "v1/hardware/power/start", { body: payload });
  }

  async updatePowerConfig(
    mutator: (current: PowerStartPayload) => PowerStartPayload | void,
  ): Promise<PowerConfigData> {
    const current = await this.getPowerConfig();
    const payload = buildPowerStartPayload(current);
    const updated = mutator(payload) ?? payload;
    await this.setPowerConfig(updated);
    return this.getPowerConfig();
  }

  async reboot(): Promise<unknown> {
    return this.request("POST", "v1/desktop/reboot", { body: {} });
  }

  async poweroff(): Promise<unknown> {
    return this.request("POST", "v1/desktop/poweroff", { body: {} });
  }

  // ==================== Hardware Controls ====================

  async getFanConfig(): Promise<FanConfigData> {
    return this.request<FanConfigData>("GET", "v1/hardware/fan/config");
  }

  async setFanMode(mode: 1 | 2 | 3): Promise<unknown> {
    return this.request("GET", "v1/hardware/fan/start", { params: { mode } });
  }

  async getCpuConfig(): Promise<CpuConfigData> {
    return this.request<CpuConfigData>("GET", "v1/hardware/cpu/config");
  }

  async setCpuFrequencyMode(frequency: 0 | 1 | 2): Promise<unknown> {
    return this.request("POST", "v1/hardware/cpu/frequency", { body: { frequency } });
  }

  async getLedConfig(): Promise<LedConfigData> {
    return this.request<LedConfigData>("GET", "v1/hardware/led/config");
  }

  async startLed(info: LedConfigData["info"] = []): Promise<unknown> {
    return this.request("POST", "v1/hardware/led/start", { body: { info } });
  }

  async stopLed(): Promise<unknown> {
    return this.request("GET", "v1/hardware/led/stop");
  }

  async getBuzzerConfig(): Promise<BuzzerConfigData> {
    return this.request<BuzzerConfigData>("GET", "v1/hardware/buzzer/config");
  }

  async setBuzzerConfig(config: BuzzerConfigData): Promise<unknown> {
    return this.request("POST", "v1/hardware/buzzer/start", { body: config });
  }

  async muteBuzzer(): Promise<unknown> {
    return this.request("POST", "v1/hardware/buzzer/mute", { body: {} });
  }

  async getZramConfig(): Promise<ZramConfigData> {
    return this.request<ZramConfigData>("GET", "v1/hardware/zram/config");
  }

  async startZram(): Promise<unknown> {
    return this.request("POST", "v1/hardware/zram/start", { body: {} });
  }

  async stopZram(): Promise<unknown> {
    return this.request("POST", "v1/hardware/zram/stop", { body: {} });
  }

  async getUpsConfig(): Promise<UpsConfigData> {
    return this.request<UpsConfigData>("GET", "v1/hardware/ups/config", { timeoutMs: 35_000 });
  }
}

/**
 * Convert `GET /v1/hardware/power/config` response into a complete `POST /v1/hardware/power/start` payload,
 * matching UGOS `power-BPemA6KP.js` logic for `excluded_pool_names` / `excluded_disk_devs`.
 */
export function buildPowerStartPayload(cfg: PowerConfigData): PowerStartPayload {
  const extractExcluded = (
    targetInfo?: PowerConfigData["hard_drive_target_info"],
    fallbackScope?: PowerConfigData["hard_drive_scope"],
  ) => {
    if (targetInfo) {
      const excludedPoolNames: string[] = [];
      const excludedDiskDevs: string[] = [];
      for (const pool of targetInfo.pools ?? []) {
        if (pool.support_idle && !pool.is_selected) {
          excludedPoolNames.push(pool.pool_name);
        }
      }
      for (const disk of targetInfo.free_disks ?? []) {
        if (disk.support_idle && !disk.is_selected) {
          excludedDiskDevs.push(disk.dev_name);
        }
      }
      return {
        excluded_pool_names: excludedPoolNames,
        excluded_disk_devs: excludedDiskDevs,
      };
    }
    return {
      excluded_pool_names: [...(fallbackScope?.excluded_pool_names ?? [])],
      excluded_disk_devs: [...(fallbackScope?.excluded_disk_devs ?? [])],
    };
  };

  const timeSwitches: PowerTimeSwitch[] = (cfg.time_switches ?? []).map((item) => ({
    frequency: [...item.frequency].sort((a, b) => a - b),
    time: item.time,
    action: item.action,
  }));

  const hdTime = cfg.hard_drive_time === 0 ? 10 : cfg.hard_drive_time;
  const usbTime = cfg.usb_hard_drive_time === 0 ? 10 : cfg.usb_hard_drive_time;

  return {
    power_boot: Boolean(cfg.power_boot),
    wake_on: Boolean(cfg.wake_on),
    hard_drive_flag: Boolean(cfg.hard_drive_flag),
    hard_drive_unit: cfg.hard_drive_unit || ([10, 20, 30].includes(hdTime) ? "M" : "H"),
    hard_drive_time: hdTime,
    hard_drive_strategy: cfg.hard_drive_strategy || 1,
    hard_drive_scope: extractExcluded(cfg.hard_drive_target_info, cfg.hard_drive_scope),
    usb_hard_drive_flag: Boolean(cfg.usb_hard_drive_flag),
    usb_hard_drive_unit: cfg.usb_hard_drive_unit || ([10, 20, 30].includes(usbTime) ? "M" : "H"),
    usb_hard_drive_time: usbTime,
    usb_hard_drive_strategy: cfg.usb_hard_drive_strategy || 1,
    usb_hard_drive_scope: extractExcluded(cfg.usb_hard_drive_target_info, cfg.usb_hard_drive_scope),
    time_switches: timeSwitches,
    enable_hard_drive_sleep_log: Boolean(cfg.enable_hard_drive_sleep_log),
    enable_scheduled_power: Boolean(cfg.enable_scheduled_power),
  };
}
