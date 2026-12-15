import type { Command } from "commander";
import { normalizeBaseUrl } from "../client/http.js";
import { UgosClient } from "../client/ugos.js";
import {
  clearProfileSession,
  getConfigPath,
  loadConfig,
  resolveProfile,
  saveConfig,
  upsertProfile,
} from "../config/store.js";
import { c, printTable, promptLine, promptPassword } from "../format/display.js";
import { createClientFromContext, getGlobalOptions, outputJson, runAction } from "./context.js";

export function registerAuthCommands(program: Command): void {
  // ugnas ping
  program
    .command("ping")
    .description("探活检测 NAS 是否在线（免登录，调用 /system/check）")
    .action(
      runAction(async (_opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd, { requireAuth: false });
        const start = Date.now();
        const data = await client.ping();
        const latencyMs = Date.now() - start;

        if (globalOpts.json) {
          outputJson({ host: client.baseUrl, latencyMs, ...data });
          return;
        }
        console.log(
          `${c.green("●")} ${c.bold(client.baseUrl)} 在线 (${latencyMs}ms) — 型号: ${c.cyan(data.model)}, 配色: ${data.color}`,
        );
      }),
    );

  // ugnas login
  program
    .command("login")
    .description("登录绿联 NAS 并保存加密会话到本地配置（支持 2FA）")
    .option("-u, --user <username>", "NAS 用户名")
    .option("-p, --password <password>", "NAS 密码（不传则安全交互输入）")
    .option("--otp <code>", "两步验证码（TOTP 或邮箱验证码）")
    .option("--email-otp", "使用邮箱验证码完成 2FA（默认 TOTP）", false)
    .option("--no-keepalive", "关闭保持登录状态")
    .option("--set-default", "将该 profile 设为默认", true)
    .action(
      runAction(async (opts, cmd: Command) => {
        const globalOpts = getGlobalOptions(cmd);
        const { config, name, profile } = resolveProfile(globalOpts.profile);

        let rawHost = globalOpts.host || process.env.UGNAS_HOST || profile?.host;
        if (!rawHost) {
          rawHost = await promptLine("NAS 地址 (如 http://nas.local:9999): ");
        }
        const baseUrl = normalizeBaseUrl(rawHost);

        let username = opts.user || process.env.UGNAS_USER || profile?.username;
        if (!username) {
          username = await promptLine("用户名: ");
        }

        let password = opts.password || process.env.UGNAS_PASSWORD;
        if (!password) {
          password = await promptPassword(`密码 (${username}@${baseUrl}): `);
        }

        const insecure = Boolean(globalOpts.insecure ?? profile?.insecure);
        const client = new UgosClient({
          host: baseUrl,
          clientId: config.clientId,
          insecure,
        });

        let result = await client.login({
          username,
          password,
          keepalive: opts.keepalive,
        });

        if (result.needOtp || result.needForceOtp) {
          if (!result.tokenId) {
            throw new Error("NAS requires 2FA verification but did not return token_id");
          }
          const code =
            opts.otp ||
            (await promptLine(
              opts.emailOtp ? "请输入邮箱 2FA 验证码: " : "请输入身份验证器 2FA 验证码: ",
            ));
          result = await client.verifyTwoFactor({
            code,
            tokenId: result.tokenId,
            type: opts.emailOtp ? 2 : 1,
            trust: true,
          });
        }

        if (!result.token || !result.enPublicKey) {
          throw new Error("Login succeeded but response did not include token or public_key");
        }

        // Best-effort fetch of device MAC/model/name for WOL and display
        let mac = profile?.mac;
        let model = result.raw.model ?? profile?.model;
        let nasName = result.raw.nas_name ?? profile?.nasName;
        try {
          const info = await client.getMachineCommon();
          mac = info.common.mac?.[0] ?? info.hardware.net?.[0]?.mac ?? mac;
          model = info.common.model ?? model;
          nasName = info.common.nas_name ?? nasName;
        } catch {
          // Non-fatal
        }

        upsertProfile(
          {
            name,
            host: baseUrl,
            username,
            token: result.token,
            tokenId: result.tokenId,
            tokenWhere: result.tokenWhere,
            enPublicKey: result.enPublicKey,
            mac,
            model,
            nasName,
            insecure,
          },
          Boolean(opts.setDefault),
        );

        if (globalOpts.json) {
          outputJson({
            ok: true,
            profile: name,
            host: baseUrl,
            username,
            model,
            nasName,
            mac,
            tokenWhere: result.tokenWhere,
            configPath: getConfigPath(),
          });
          return;
        }

        console.log(
          `${c.green("✔")} 登录成功: ${c.bold(username)}@${c.cyan(nasName || baseUrl)} (${model || "UGREEN NAS"})`,
        );
        if (mac) {
          console.log(`  已记录网卡 MAC: ${c.dim(mac)}（关机后可用 \`ugnas power wake\` 远程唤醒）`);
        }
        console.log(`  配置已保存: ${c.dim(getConfigPath())} (profile: ${name})`);
      }),
    );

  // ugnas whoami
  program
    .command("whoami")
    .description("查看当前已登录的 NAS 账号与会话状态")
    .action(
      runAction(async (_opts, cmd: Command) => {
        const { client, profileName, profile, globalOpts } = createClientFromContext(cmd);
        const [loginInfo, userInfo] = await Promise.all([
          client.isLogin(),
          client.getCurrentUser().catch(() => ({})),
        ]);

        if (globalOpts.json) {
          outputJson({
            profile: profileName,
            host: client.baseUrl,
            username: profile?.username,
            loginInfo,
            userInfo,
          });
          return;
        }

        const uname =
          (userInfo as Record<string, unknown>).username ??
          profile?.username ??
          "unknown";
        console.log(`${c.green("●")} 会话有效`);
        console.log(`  Profile : ${c.bold(profileName)}`);
        console.log(`  Host    : ${client.baseUrl}`);
        console.log(`  User    : ${c.cyan(String(uname))}`);
        if (profile?.nasName || profile?.model) {
          console.log(`  Device  : ${profile.nasName ?? ""} (${profile.model ?? ""})`);
        }
        if (profile?.mac) {
          console.log(`  MAC     : ${profile.mac}`);
        }
      }),
    );

  // ugnas refresh
  program
    .command("refresh")
    .description("刷新当前登录 Token 有效期")
    .action(
      runAction(async (_opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        const data = await client.refreshToken();
        if (globalOpts.json) {
          outputJson({ ok: true, data });
          return;
        }
        console.log(`${c.green("✔")} 会话 Token 已刷新`);
      }),
    );

  // ugnas logout
  program
    .command("logout")
    .description("退出登录并清除本地保存的 Token")
    .option("--local-only", "仅清除本地配置，不请求服务端登出", false)
    .action(
      runAction(async (opts, cmd: Command) => {
        const globalOpts = getGlobalOptions(cmd);
        const { name, profile } = resolveProfile(globalOpts.profile);
        if (!opts.localOnly && profile?.token && profile?.enPublicKey && profile?.host) {
          try {
            const { client } = createClientFromContext(cmd);
            await client.logout();
          } catch {
            // Still clear local credentials even if server is unreachable or token expired
          }
        }
        clearProfileSession(name);
        if (globalOpts.json) {
          outputJson({ ok: true, profile: name });
          return;
        }
        console.log(`${c.green("✔")} 已注销 profile "${name}" 的登录会话`);
      }),
    );

  // ugnas config
  const configCmd = program.command("config").description("管理本地 NAS 配置与多设备 Profile");

  configCmd
    .command("show")
    .description("查看所有已保存的 Profile 与配置路径")
    .action(
      runAction(async (_opts, cmd: Command) => {
        const globalOpts = getGlobalOptions(cmd);
        const cfg = loadConfig();
        const safeProfiles = Object.values(cfg.profiles).map((p) => ({
          name: p.name,
          default: p.name === cfg.defaultProfile,
          host: p.host,
          username: p.username ?? "",
          loggedIn: Boolean(p.token && p.enPublicKey),
          model: p.model ?? "",
          nasName: p.nasName ?? "",
          mac: p.mac ?? "",
          insecure: Boolean(p.insecure),
        }));

        if (globalOpts.json) {
          outputJson({
            configPath: getConfigPath(),
            defaultProfile: cfg.defaultProfile,
            profiles: safeProfiles,
          });
          return;
        }

        console.log(`配置文件: ${c.dim(getConfigPath())}`);
        if (safeProfiles.length === 0) {
          console.log(c.yellow("尚无已保存的 NAS 配置。请运行 `ugnas login` 进行登录。"));
          return;
        }
        printTable(
          ["Profile", "Host", "用户", "设备", "MAC", "状态"],
          safeProfiles.map((p) => [
            p.default ? `${c.cyan(p.name)} *` : p.name,
            p.host,
            p.username || "-",
            p.nasName || p.model || "-",
            p.mac || "-",
            p.loggedIn ? c.green("已登录") : c.dim("未登录"),
          ]),
        );
      }),
    );

  configCmd
    .command("use <profile>")
    .description("切换默认 NAS Profile")
    .action(
      runAction(async (profileName: string, _opts, cmd: Command) => {
        const globalOpts = getGlobalOptions(cmd);
        const cfg = loadConfig();
        if (!cfg.profiles[profileName]) {
          throw new Error(`Profile "${profileName}" does not exist.`);
        }
        cfg.defaultProfile = profileName;
        saveConfig(cfg);
        if (globalOpts.json) {
          outputJson({ ok: true, defaultProfile: profileName });
          return;
        }
        console.log(`${c.green("✔")} 默认 Profile 已切换为: ${c.cyan(profileName)}`);
      }),
    );

  configCmd
    .command("set")
    .description("修改当前 Profile 的主机地址、MAC 地址或 TLS 校验设置")
    .option("--host <url>", "设置 NAS 地址")
    .option("--mac <mac>", "设置网卡 MAC 地址（用于 WOL 唤醒）")
    .option("--insecure <on|off>", "是否忽略自签 HTTPS 证书")
    .action(
      runAction(async (opts, cmd: Command) => {
        const globalOpts = getGlobalOptions(cmd);
        const { name, profile } = resolveProfile(globalOpts.profile);
        const nextHost = opts.host ? normalizeBaseUrl(opts.host) : profile?.host;
        if (!nextHost) {
          throw new Error("Host is required when creating a new profile.");
        }
        const insecure =
          opts.insecure !== undefined
            ? ["on", "true", "1", "yes"].includes(String(opts.insecure).toLowerCase())
            : profile?.insecure;

        upsertProfile({
          ...profile,
          name,
          host: nextHost,
          mac: opts.mac ?? profile?.mac,
          insecure,
        });

        if (globalOpts.json) {
          outputJson({ ok: true, profile: name, host: nextHost, mac: opts.mac ?? profile?.mac });
          return;
        }
        console.log(`${c.green("✔")} Profile "${name}" 已更新`);
      }),
    );

  configCmd
    .command("rm <profile>")
    .description("删除指定的 Profile")
    .action(
      runAction(async (profileName: string, _opts, cmd: Command) => {
        const globalOpts = getGlobalOptions(cmd);
        const cfg = loadConfig();
        if (!cfg.profiles[profileName]) {
          throw new Error(`Profile "${profileName}" does not exist.`);
        }
        delete cfg.profiles[profileName];
        if (cfg.defaultProfile === profileName) {
          cfg.defaultProfile = Object.keys(cfg.profiles)[0] ?? "default";
        }
        saveConfig(cfg);
        if (globalOpts.json) {
          outputJson({ ok: true, removed: profileName });
          return;
        }
        console.log(`${c.green("✔")} 已删除 Profile "${profileName}"`);
      }),
    );
}
