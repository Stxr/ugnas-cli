import type { Command } from "commander";
import { sendWakeOnLan } from "../client/wol.js";
import { resolveProfile } from "../config/store.js";
import {
  c,
  confirmAction,
  findScheduleConflict,
  formatDaysZh,
  parseDaysSpec,
  parseOnOff,
  parsePowerAction,
  parseSleepDuration,
  parseTimeHHmm,
  printTable,
} from "../format/display.js";
import type { PowerConfigData, PowerTimeSwitch } from "../types.js";
import { createClientFromContext, getGlobalOptions, outputJson, runAction } from "./context.js";

function renderScheduleTable(enabled: boolean, switches: PowerTimeSwitch[] | null | undefined): void {
  const list = switches ?? [];
  console.log(
    `定时开关机总开关: ${enabled ? c.green("已启用") : c.dim("未启用")}（共 ${list.length} 条计划）`,
  );
  if (list.length === 0) {
    console.log(c.dim("  暂无定时开关机计划。"));
    return;
  }
  printTable(
    ["#", "频率", "时间", "动作"],
    list.map((item, idx) => [
      String(idx + 1),
      formatDaysZh(item.frequency),
      c.bold(item.time),
      item.action === "open" ? c.green("开机 (open)") : c.yellow("关机 (close)"),
    ]),
  );
}

function renderPowerConfig(cfg: PowerConfigData): void {
  const boolText = (v: boolean) => (v ? c.green("开启") : c.dim("关闭"));
  const strategyText = (s: number) => (s === 2 ? "读写唤醒" : "登录唤醒");
  const unitText = (u: string) => (u === "H" ? "小时" : "分钟");

  console.log(c.bold("开关机设置"));
  console.log(`  通电自动开机     : ${boolText(cfg.power_boot)}`);
  console.log(`  网络唤醒 (WOL)   : ${boolText(cfg.wake_on)}`);
  console.log("");

  renderScheduleTable(cfg.enable_scheduled_power, cfg.time_switches);
  console.log("");

  console.log(c.bold("硬盘休眠"));
  console.log(
    `  内置硬盘休眠     : ${boolText(cfg.hard_drive_flag)}` +
      (cfg.hard_drive_flag
        ? `（闲置 ${cfg.hard_drive_time} ${unitText(cfg.hard_drive_unit)}，${strategyText(cfg.hard_drive_strategy)}，日志: ${boolText(cfg.enable_hard_drive_sleep_log)}）`
        : ""),
  );
  console.log(
    `  USB 硬盘休眠     : ${boolText(cfg.usb_hard_drive_flag)}` +
      (cfg.usb_hard_drive_flag
        ? `（闲置 ${cfg.usb_hard_drive_time} ${unitText(cfg.usb_hard_drive_unit)}，${strategyText(cfg.usb_hard_drive_strategy)}）`
        : ""),
  );
}

function parseWakeStrategy(val: string): 1 | 2 {
  const v = val.trim().toLowerCase();
  if (["login", "1", "登录"].includes(v)) return 1;
  if (["rw", "io", "readwrite", "2", "读写"].includes(v)) return 2;
  throw new Error(`Invalid wake strategy "${val}". Use login (登录唤醒) or rw (读写唤醒).`);
}

export function registerPowerCommands(program: Command): void {
  const powerCmd = program
    .command("power")
    .description("电源管理：定时开关机、通电自启、WOL 唤醒、硬盘休眠、立即关机/重启");

  // ugnas power config
  powerCmd
    .command("config")
    .description("查看当前电源、定时开关机与硬盘休眠完整配置")
    .action(
      runAction(async (_opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        const cfg = await client.getPowerConfig();
        if (globalOpts.json) {
          outputJson(cfg);
          return;
        }
        renderPowerConfig(cfg);
      }),
    );

  // ugnas power set
  powerCmd
    .command("set")
    .description("修改电源与硬盘休眠选项（自动保留未指定的原配置）")
    .option("--auto-boot <on|off>", "通电自动开机")
    .option("--wol <on|off>", "启用网络唤醒 (WOL)")
    .option("--schedule <on|off>", "定时开关机总开关")
    .option("--disk-sleep <on|off>", "启用内置硬盘休眠")
    .option("--disk-sleep-time <duration>", "内置硬盘闲置休眠时长 (10m|20m|30m|1h|2h|3h)")
    .option("--disk-wake <login|rw>", "内置硬盘唤醒策略 (login|rw)")
    .option("--disk-sleep-log <on|off>", "记录硬盘休眠日志")
    .option("--usb-sleep <on|off>", "启用 USB 硬盘休眠")
    .option("--usb-sleep-time <duration>", "USB 硬盘闲置休眠时长 (10m|20m|30m|1h|2h|3h)")
    .option("--usb-wake <login|rw>", "USB 硬盘唤醒策略 (login|rw)")
    .action(
      runAction(async (opts, cmd: Command) => {
        const hasAny = [
          opts.autoBoot,
          opts.wol,
          opts.schedule,
          opts.diskSleep,
          opts.diskSleepTime,
          opts.diskWake,
          opts.diskSleepLog,
          opts.usbSleep,
          opts.usbSleepTime,
          opts.usbWake,
        ].some((v) => v !== undefined);

        if (!hasAny) {
          throw new Error("请至少提供一个要修改的选项。运行 `ugnas power set --help` 查看可用参数。");
        }

        const { client, globalOpts } = createClientFromContext(cmd);
        const updated = await client.updatePowerConfig((payload) => {
          if (opts.autoBoot !== undefined) payload.power_boot = parseOnOff(opts.autoBoot);
          if (opts.wol !== undefined) {
            payload.wake_on = parseOnOff(opts.wol);
            if (payload.wake_on) payload.power_boot = true;
          }
          if (opts.schedule !== undefined) {
            payload.enable_scheduled_power = parseOnOff(opts.schedule);
          }
          if (opts.diskSleep !== undefined) payload.hard_drive_flag = parseOnOff(opts.diskSleep);
          if (opts.diskSleepTime !== undefined) {
            const parsed = parseSleepDuration(opts.diskSleepTime);
            payload.hard_drive_time = parsed.time;
            payload.hard_drive_unit = parsed.unit;
          }
          if (opts.diskWake !== undefined) {
            payload.hard_drive_strategy = parseWakeStrategy(opts.diskWake);
          }
          if (opts.diskSleepLog !== undefined) {
            payload.enable_hard_drive_sleep_log = parseOnOff(opts.diskSleepLog);
          }
          if (opts.usbSleep !== undefined) payload.usb_hard_drive_flag = parseOnOff(opts.usbSleep);
          if (opts.usbSleepTime !== undefined) {
            const parsed = parseSleepDuration(opts.usbSleepTime);
            payload.usb_hard_drive_time = parsed.time;
            payload.usb_hard_drive_unit = parsed.unit;
          }
          if (opts.usbWake !== undefined) {
            payload.usb_hard_drive_strategy = parseWakeStrategy(opts.usbWake);
          }
        });

        if (globalOpts.json) {
          outputJson(updated);
          return;
        }
        console.log(`${c.green("✔")} 电源配置已保存\n`);
        renderPowerConfig(updated);
      }),
    );

  // ugnas power schedule ...
  const schedCmd = powerCmd.command("schedule").description("定时开关机计划管理");

  schedCmd
    .command("list", { isDefault: true })
    .description("查看当前所有定时开关机计划")
    .action(
      runAction(async (_opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        const cfg = await client.getPowerConfig();
        if (globalOpts.json) {
          outputJson({
            enable_scheduled_power: cfg.enable_scheduled_power,
            power_boot: cfg.power_boot,
            time_switches: cfg.time_switches ?? [],
          });
          return;
        }
        renderScheduleTable(cfg.enable_scheduled_power, cfg.time_switches);
      }),
    );

  schedCmd
    .command("enable")
    .description("启用定时开关机总开关")
    .action(
      runAction(async (_opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        const updated = await client.updatePowerConfig((p) => {
          p.enable_scheduled_power = true;
        });
        if (globalOpts.json) {
          outputJson({
            enable_scheduled_power: updated.enable_scheduled_power,
            time_switches: updated.time_switches ?? [],
          });
          return;
        }
        console.log(`${c.green("✔")} 已启用定时开关机\n`);
        renderScheduleTable(updated.enable_scheduled_power, updated.time_switches);
      }),
    );

  schedCmd
    .command("disable")
    .description("关闭定时开关机总开关（保留已有计划列表）")
    .action(
      runAction(async (_opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        const updated = await client.updatePowerConfig((p) => {
          p.enable_scheduled_power = false;
        });
        if (globalOpts.json) {
          outputJson({
            enable_scheduled_power: updated.enable_scheduled_power,
            time_switches: updated.time_switches ?? [],
          });
          return;
        }
        console.log(`${c.green("✔")} 已关闭定时开关机\n`);
        renderScheduleTable(updated.enable_scheduled_power, updated.time_switches);
      }),
    );

  schedCmd
    .command("add")
    .description("新增一条定时开关机计划")
    .requiredOption("-a, --action <on|off>", "动作：on/open (开机) 或 off/close (关机)")
    .requiredOption("-t, --time <HH:mm>", "执行时间（24小时制，如 02:00、08:30）")
    .option("-d, --days <spec>", "重复频率：daily|weekdays|weekend|mon-fri|1,3,5", "daily")
    .option("--enable", "若总开关未开启则一并开启", false)
    .action(
      runAction(async (opts, cmd: Command) => {
        const action = parsePowerAction(opts.action);
        const time = parseTimeHHmm(opts.time);
        const frequency = parseDaysSpec(opts.days);

        const { client, globalOpts } = createClientFromContext(cmd);
        const updated = await client.updatePowerConfig((p) => {
          const nextList: PowerTimeSwitch[] = [
            ...p.time_switches,
            { action, time, frequency },
          ];
          const conflict = findScheduleConflict(nextList);
          if (conflict) {
            throw new Error(
              `计划时间冲突：${formatDaysZh([conflict.day])} ${conflict.time} 已存在定时任务。`,
            );
          }
          p.time_switches = nextList;
          if (action === "open") {
            p.power_boot = true;
          }
          if (opts.enable) {
            p.enable_scheduled_power = true;
          }
        });

        if (globalOpts.json) {
          outputJson({
            enable_scheduled_power: updated.enable_scheduled_power,
            time_switches: updated.time_switches ?? [],
          });
          return;
        }
        console.log(
          `${c.green("✔")} 已新增计划: ${formatDaysZh(frequency)} ${time} ${action === "open" ? "开机" : "关机"}\n`,
        );
        renderScheduleTable(updated.enable_scheduled_power, updated.time_switches);
        if (!updated.enable_scheduled_power) {
          console.log(c.yellow("\n提示：定时开关机总开关当前为关闭状态，可运行 `ugnas power schedule enable` 开启。"));
        }
      }),
    );

  schedCmd
    .command("edit <index>")
    .description("编辑指定序号（从 1 开始）的定时开关机计划")
    .option("-a, --action <on|off>", "新动作：on/open 或 off/close")
    .option("-t, --time <HH:mm>", "新时间（HH:mm）")
    .option("-d, --days <spec>", "新频率（daily|weekdays|weekend|mon-fri|1,3,5）")
    .action(
      runAction(async (indexStr: string, opts, cmd: Command) => {
        const idx = Number(indexStr) - 1;
        if (!Number.isInteger(idx) || idx < 0) {
          throw new Error(`无效的计划序号 "${indexStr}"（请从 1 开始）`);
        }
        if (opts.action === undefined && opts.time === undefined && opts.days === undefined) {
          throw new Error("请至少指定 --action、--time 或 --days 之一。");
        }

        const { client, globalOpts } = createClientFromContext(cmd);
        const updated = await client.updatePowerConfig((p) => {
          if (idx >= p.time_switches.length) {
            throw new Error(`序号 ${indexStr} 超出范围（当前共 ${p.time_switches.length} 条计划）`);
          }
          const target = { ...p.time_switches[idx] };
          if (opts.action !== undefined) target.action = parsePowerAction(opts.action);
          if (opts.time !== undefined) target.time = parseTimeHHmm(opts.time);
          if (opts.days !== undefined) target.frequency = parseDaysSpec(opts.days);

          const nextList = p.time_switches.map((item, i) => (i === idx ? target : item));
          const conflict = findScheduleConflict(nextList);
          if (conflict) {
            throw new Error(
              `计划时间冲突：${formatDaysZh([conflict.day])} ${conflict.time} 已存在定时任务。`,
            );
          }
          p.time_switches = nextList;
          if (target.action === "open") {
            p.power_boot = true;
          }
        });

        if (globalOpts.json) {
          outputJson({
            enable_scheduled_power: updated.enable_scheduled_power,
            time_switches: updated.time_switches ?? [],
          });
          return;
        }
        console.log(`${c.green("✔")} 已更新第 ${indexStr} 条计划\n`);
        renderScheduleTable(updated.enable_scheduled_power, updated.time_switches);
      }),
    );

  schedCmd
    .command("rm <index>")
    .alias("delete")
    .description("删除指定序号（从 1 开始）的定时开关机计划")
    .action(
      runAction(async (indexStr: string, _opts, cmd: Command) => {
        const idx = Number(indexStr) - 1;
        if (!Number.isInteger(idx) || idx < 0) {
          throw new Error(`无效的计划序号 "${indexStr}"（请从 1 开始）`);
        }

        const { client, globalOpts } = createClientFromContext(cmd);
        let removed: PowerTimeSwitch | undefined;
        const updated = await client.updatePowerConfig((p) => {
          if (idx >= p.time_switches.length) {
            throw new Error(`序号 ${indexStr} 超出范围（当前共 ${p.time_switches.length} 条计划）`);
          }
          removed = p.time_switches[idx];
          p.time_switches = p.time_switches.filter((_, i) => i !== idx);
        });

        if (globalOpts.json) {
          outputJson({
            removed,
            enable_scheduled_power: updated.enable_scheduled_power,
            time_switches: updated.time_switches ?? [],
          });
          return;
        }
        console.log(`${c.green("✔")} 已删除第 ${indexStr} 条计划\n`);
        renderScheduleTable(updated.enable_scheduled_power, updated.time_switches);
      }),
    );

  schedCmd
    .command("clear")
    .description("清空所有定时开关机计划")
    .option("-y, --yes", "跳过确认提示", false)
    .action(
      runAction(async (opts, cmd: Command) => {
        if (!opts.yes && !(await confirmAction("确认清空所有定时开关机计划?"))) {
          console.log("已取消。");
          return;
        }
        const { client, globalOpts } = createClientFromContext(cmd);
        const updated = await client.updatePowerConfig((p) => {
          p.time_switches = [];
        });
        if (globalOpts.json) {
          outputJson({
            enable_scheduled_power: updated.enable_scheduled_power,
            time_switches: updated.time_switches ?? [],
          });
          return;
        }
        console.log(`${c.green("✔")} 已清空所有定时开关机计划`);
      }),
    );

  // ugnas power reboot
  powerCmd
    .command("reboot")
    .description("立即重启 NAS")
    .option("-y, --yes", "跳过确认提示", false)
    .action(
      runAction(async (opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        if (!opts.yes && !(await confirmAction(`确认立即重启 ${client.baseUrl}?`))) {
          console.log("已取消。");
          return;
        }
        const data = await client.reboot();
        if (globalOpts.json) {
          outputJson({ ok: true, action: "reboot", data });
          return;
        }
        console.log(`${c.green("✔")} 重启指令已发送至 ${client.baseUrl}`);
      }),
    );

  // ugnas power off
  powerCmd
    .command("off")
    .alias("shutdown")
    .description("立即关闭 NAS")
    .option("-y, --yes", "跳过确认提示", false)
    .action(
      runAction(async (opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        if (!opts.yes && !(await confirmAction(`确认立即关闭 ${client.baseUrl}?`))) {
          console.log("已取消。");
          return;
        }
        const data = await client.poweroff();
        if (globalOpts.json) {
          outputJson({ ok: true, action: "poweroff", data });
          return;
        }
        console.log(`${c.green("✔")} 关机指令已发送至 ${client.baseUrl}`);
      }),
    );

  // ugnas power wake
  powerCmd
    .command("wake")
    .alias("wol")
    .description("发送局域网 Wake-on-LAN (WOL) 魔术包远程开机（无需登录）")
    .option("--mac <mac>", "目标网卡 MAC 地址（不传则使用已保存的 Profile MAC）")
    .option("--broadcast <ip>", "广播地址", "255.255.255.255")
    .option("--port <port>", "UDP 端口", "9")
    .action(
      runAction(async (opts, cmd: Command) => {
        const globalOpts = getGlobalOptions(cmd);
        const { profile } = resolveProfile(globalOpts.profile);
        const mac = opts.mac || profile?.mac;
        if (!mac) {
          throw new Error(
            "未找到目标 MAC 地址。请传入 --mac <aa:bb:cc:dd:ee:ff>，或先登录/运行一次 `ugnas status` 自动记录 MAC。",
          );
        }
        const port = Number(opts.port) || 9;
        const result = await sendWakeOnLan(mac, {
          broadcast: opts.broadcast,
          port,
        });
        if (globalOpts.json) {
          outputJson({ ok: true, ...result });
          return;
        }
        console.log(
          `${c.green("✔")} 已向 ${c.cyan(result.mac)} 发送 ${result.packetsSent} 个 WOL 魔术包 (${result.broadcast}:${result.port})`,
        );
      }),
    );
}
