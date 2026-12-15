import type { Command } from "commander";
import { c, confirmAction, parseOnOff } from "../format/display.js";
import { createClientFromContext, outputJson, runAction } from "./context.js";

const FAN_MODES: Record<number, string> = {
  1: "静音 (mute)",
  2: "自动 (auto)",
  3: "全速 (full)",
  4: "自定义 (custom)",
};

const CPU_MODES: Record<number, string> = {
  0: "高性能 (performance)",
  1: "平衡 (balance)",
  2: "节能 (save)",
};

function parseFanMode(input: string): 1 | 2 | 3 {
  const v = input.trim().toLowerCase();
  if (["1", "mute", "quiet", "silent", "静音"].includes(v)) return 1;
  if (["2", "auto", "normal", "default", "自动"].includes(v)) return 2;
  if (["3", "full", "max", "high", "全速"].includes(v)) return 3;
  throw new Error(`Invalid fan mode "${input}". Use mute (1), auto (2), or full (3).`);
}

function parseCpuMode(input: string): 0 | 1 | 2 {
  const v = input.trim().toLowerCase();
  if (["0", "performance", "perf", "high", "高性能"].includes(v)) return 0;
  if (["1", "balance", "balanced", "auto", "平衡"].includes(v)) return 1;
  if (["2", "save", "powersave", "eco", "low", "节能"].includes(v)) return 2;
  throw new Error(`Invalid CPU mode "${input}". Use performance (0), balance (1), or save (2).`);
}

export function registerHardwareCommands(program: Command): void {
  // ==================== fan ====================
  const fanCmd = program.command("fan").description("冷却风扇模式查询与设置");

  fanCmd
    .command("status", { isDefault: true })
    .description("查看风扇模式与当前转速")
    .action(
      runAction(async (_opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        const [fanCfg, overview] = await Promise.all([
          client.getFanConfig(),
          client.getTaskmgrOverview().catch(() => null),
        ]);
        const rpm = overview?.device_fan?.[0]?.speed;
        if (globalOpts.json) {
          outputJson({ ...fanCfg, device_fan_rpm: rpm });
          return;
        }
        console.log(`风扇模式 : ${c.cyan(FAN_MODES[fanCfg.mode] ?? String(fanCfg.mode))}`);
        if (rpm !== undefined) {
          console.log(`当前转速 : ${c.bold(`${rpm} RPM`)}`);
        }
        console.log(`自定义曲线: ${fanCfg.support_custom ? "支持" : "不支持"}`);
      }),
    );

  fanCmd
    .command("set <mode>")
    .description("设置风扇模式：mute (静音) | auto (自动) | full (全速)")
    .action(
      runAction(async (modeArg: string, _opts, cmd: Command) => {
        const mode = parseFanMode(modeArg);
        const { client, globalOpts } = createClientFromContext(cmd);
        await client.setFanMode(mode);
        const updated = await client.getFanConfig();
        if (globalOpts.json) {
          outputJson({ ok: true, mode, config: updated });
          return;
        }
        console.log(`${c.green("✔")} 风扇模式已设为: ${c.cyan(FAN_MODES[updated.mode] ?? FAN_MODES[mode])}`);
      }),
    );

  // ==================== cpu ====================
  const cpuCmd = program.command("cpu").description("CPU 电源/频率模式查询与设置");

  cpuCmd
    .command("status", { isDefault: true })
    .description("查看当前 CPU 电源模式")
    .action(
      runAction(async (_opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        const cfg = await client.getCpuConfig();
        if (globalOpts.json) {
          outputJson(cfg);
          return;
        }
        console.log(`CPU 模式 : ${c.cyan(CPU_MODES[cfg.frequency] ?? String(cfg.frequency))}`);
        console.log(`设备支持 : ${cfg.isSupport === 1 ? c.green("支持") : c.dim("不支持")}`);
      }),
    );

  cpuCmd
    .command("set <mode>")
    .description("设置 CPU 电源模式：performance (高性能) | balance (平衡) | save (节能)")
    .action(
      runAction(async (modeArg: string, _opts, cmd: Command) => {
        const frequency = parseCpuMode(modeArg);
        const { client, globalOpts } = createClientFromContext(cmd);
        await client.setCpuFrequencyMode(frequency);
        const updated = await client.getCpuConfig();
        if (globalOpts.json) {
          outputJson({ ok: true, frequency, config: updated });
          return;
        }
        console.log(`${c.green("✔")} CPU 电源模式已设为: ${c.cyan(CPU_MODES[updated.frequency] ?? CPU_MODES[frequency])}`);
      }),
    );

  // ==================== led ====================
  const ledCmd = program.command("led").description("LED 指示灯开关与亮度设置");

  ledCmd
    .command("status", { isDefault: true })
    .description("查看 LED 指示灯开关与亮度配置")
    .action(
      runAction(async (_opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        const cfg = await client.getLedConfig();
        if (globalOpts.json) {
          outputJson(cfg);
          return;
        }
        console.log(`LED 状态 : ${cfg.status === 1 ? c.green("开启") : c.dim("关闭")}`);
        console.log(`模式     : ${cfg.mode}`);
        for (const item of cfg.info ?? []) {
          const brights = item.timeConfig.map((t) => `${t.bright}%`).join(", ");
          console.log(`  星期 [${item.days.join(",")}] -> 亮度: ${brights}`);
        }
      }),
    );

  ledCmd
    .command("on")
    .description("开启 LED 指示灯（可选指定亮度 0-100）")
    .option("-b, --brightness <0-100>", "设置全局亮度百分比 (0-100)")
    .action(
      runAction(async (opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        if (opts.brightness !== undefined) {
          const bright = Number(opts.brightness);
          if (!Number.isFinite(bright) || bright < 0 || bright > 100) {
            throw new Error(`Invalid brightness "${opts.brightness}". Expected 0..100.`);
          }
          const current = await client.getLedConfig();
          const info =
            current.info && current.info.length > 0
              ? current.info.map((entry) => ({
                  ...entry,
                  timeConfig: (entry.timeConfig?.length
                    ? entry.timeConfig
                    : [{ time: [], bright }]
                  ).map((tc) => ({ ...tc, bright: Math.round(bright) })),
                }))
              : [
                  { days: [7, 6], timeConfig: [{ time: [], bright: Math.round(bright) }] },
                  { days: [1, 2, 3, 4, 5], timeConfig: [{ time: [], bright: Math.round(bright) }] },
                ];
          await client.startLed(info);
        } else {
          await client.startLed([]);
        }
        const updated = await client.getLedConfig();
        if (globalOpts.json) {
          outputJson({ ok: true, config: updated });
          return;
        }
        console.log(
          `${c.green("✔")} LED 指示灯已开启` +
            (opts.brightness !== undefined ? `（亮度 ${Math.round(Number(opts.brightness))}%）` : ""),
        );
      }),
    );

  ledCmd
    .command("off")
    .description("关闭 LED 指示灯")
    .action(
      runAction(async (_opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        await client.stopLed();
        if (globalOpts.json) {
          outputJson({ ok: true, status: 0 });
          return;
        }
        console.log(`${c.green("✔")} LED 指示灯已关闭`);
      }),
    );

  // ==================== buzzer ====================
  const buzzerCmd = program.command("buzzer").description("蜂鸣器提示音查询、配置与静音");

  buzzerCmd
    .command("status", { isDefault: true })
    .description("查看蜂鸣器告警配置")
    .action(
      runAction(async (_opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        const cfg = await client.getBuzzerConfig();
        if (globalOpts.json) {
          outputJson(cfg);
          return;
        }
        const flag = (n: number) => (n ? c.green("开启") : c.dim("关闭"));
        console.log(`风扇故障告警 : ${flag(cfg.fan_fault)}`);
        console.log(`高温告警     : ${flag(cfg.temperature_too_high)}`);
        console.log(`缓存异常告警 : ${flag(cfg.cache_exception)}`);
        console.log(`开机提示音   : ${flag(cfg.system_startup)}`);
        console.log(`关机提示音   : ${flag(cfg.system_shutdown)}`);
      }),
    );

  buzzerCmd
    .command("set")
    .description("修改蜂鸣器触发条件")
    .option("--fan-fault <on|off>", "风扇故障告警")
    .option("--temp-high <on|off>", "温度过高告警")
    .option("--cache-err <on|off>", "缓存异常告警")
    .option("--startup <on|off>", "开机提示音")
    .option("--shutdown <on|off>", "关机提示音")
    .action(
      runAction(async (opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        const current = await client.getBuzzerConfig();
        const next = { ...current };
        if (opts.fanFault !== undefined) next.fan_fault = parseOnOff(opts.fanFault) ? 1 : 0;
        if (opts.tempHigh !== undefined) next.temperature_too_high = parseOnOff(opts.tempHigh) ? 1 : 0;
        if (opts.cacheErr !== undefined) next.cache_exception = parseOnOff(opts.cacheErr) ? 1 : 0;
        if (opts.startup !== undefined) next.system_startup = parseOnOff(opts.startup) ? 1 : 0;
        if (opts.shutdown !== undefined) next.system_shutdown = parseOnOff(opts.shutdown) ? 1 : 0;

        await client.setBuzzerConfig(next);
        if (globalOpts.json) {
          outputJson({ ok: true, config: next });
          return;
        }
        console.log(`${c.green("✔")} 蜂鸣器配置已更新`);
      }),
    );

  buzzerCmd
    .command("mute")
    .description("立即静音当前蜂鸣器告警声")
    .action(
      runAction(async (_opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        await client.muteBuzzer();
        if (globalOpts.json) {
          outputJson({ ok: true });
          return;
        }
        console.log(`${c.green("✔")} 蜂鸣器已静音`);
      }),
    );

  // ==================== zram ====================
  const zramCmd = program.command("zram").description("内存压缩 (ZRAM) 查询与开关");

  zramCmd
    .command("status", { isDefault: true })
    .description("查看内存压缩状态")
    .action(
      runAction(async (_opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        const cfg = await client.getZramConfig();
        if (globalOpts.json) {
          outputJson(cfg);
          return;
        }
        console.log(`内存压缩 (ZRAM): ${cfg.enable ? c.green("已启用") : c.dim("未启用")}`);
      }),
    );

  zramCmd
    .command("enable")
    .description("启用内存压缩")
    .action(
      runAction(async (_opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        await client.startZram();
        if (globalOpts.json) {
          outputJson({ ok: true, enable: true });
          return;
        }
        console.log(`${c.green("✔")} 已启用内存压缩 (ZRAM)`);
      }),
    );

  zramCmd
    .command("disable")
    .description("关闭内存压缩（注意：可能需要重启 NAS 生效）")
    .option("-y, --yes", "跳过确认提示", false)
    .option("--reboot", "关闭后自动发送重启命令", false)
    .action(
      runAction(async (opts, cmd: Command) => {
        if (!opts.yes && !(await confirmAction("确认关闭内存压缩 (ZRAM)?"))) {
          console.log("已取消。");
          return;
        }
        const { client, globalOpts } = createClientFromContext(cmd);
        await client.stopZram();
        if (opts.reboot) {
          await client.reboot();
        }
        if (globalOpts.json) {
          outputJson({ ok: true, enable: false, rebooted: Boolean(opts.reboot) });
          return;
        }
        console.log(
          `${c.green("✔")} 已关闭内存压缩` +
            (opts.reboot ? "，并已发送重启指令。" : "（如需立即生效请重启 NAS）。"),
        );
      }),
    );

  // ==================== ups ====================
  const upsCmd = program.command("ups").description("不断电系统 (UPS) 状态查询");

  upsCmd
    .command("status", { isDefault: true })
    .description("查看 UPS 连接与电池状态")
    .action(
      runAction(async (_opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        const cfg = await client.getUpsConfig();
        if (globalOpts.json) {
          outputJson(cfg);
          return;
        }
        const connected = cfg.usb_ups_connected || cfg.snmp_ups_connected || cfg.nut_ups_connected;
        console.log(`UPS 服务 : ${cfg.status ? c.green("已启用") : c.dim("未启用")}`);
        console.log(`连接状态 : ${connected ? c.green("已连接") : c.dim("未连接")}`);
        if (connected && cfg.ups_info) {
          console.log(`设备型号 : ${cfg.ups_info.supplier} ${cfg.ups_info.product_mode}`);
          console.log(`剩余电量 : ${cfg.ups_info.battery_capacity || "-"}`);
          console.log(`预计供电 : ${cfg.ups_info.estimate_supply_time} 秒`);
        }
      }),
    );
}
