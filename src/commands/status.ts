import type { Command } from "commander";
import {
  c,
  confirmAction,
  formatBytes,
  formatDuration,
  formatRate,
  printTable,
  progressBar,
} from "../format/display.js";
import type { TaskmgrProcessRaw } from "../types.js";
import {
  createClientFromContext,
  outputJson,
  rememberDeviceMetadata,
  runAction,
} from "./context.js";

function renderStatusDashboard(
  machine: Awaited<ReturnType<ReturnType<typeof createClientFromContext>["client"]["getMachineCommon"]>>,
  stat: Awaited<ReturnType<ReturnType<typeof createClientFromContext>["client"]["getTaskmgrStatAll"]>>,
  storage: Awaited<ReturnType<ReturnType<typeof createClientFromContext>["client"]["getStorageInfo"]>>,
): void {
  const cpuPoint = stat.overview.cpu?.at(-1);
  const memPoint = stat.overview.mem?.at(-1);
  const netPoint = stat.overview.net?.at(-1);
  const fanPoint = stat.overview.device_fan?.[0];
  const cpuHw = machine.hardware.cpu?.[0];
  const netHw = machine.hardware.net?.[0];
  const memStruct = stat.mem?.structure;

  console.log(
    `${c.bold(c.cyan(machine.common.nas_name))} (${machine.common.model})  ` +
      `UGOS Pro ${c.green(machine.common.system_version)}  ` +
      `${c.dim(`SN: ${machine.common.serial}`)}`,
  );
  console.log(
    `运行时间: ${c.bold(formatDuration(machine.common.run_time))}  ` +
      `上次开机: ${machine.common.last_turn_on_time}  ` +
      (netHw ? `网络: ${netHw.ip} (${netHw.speed}Mbps, ${netHw.mac})` : ""),
  );
  console.log("");

  const cpuPct = cpuPoint?.used_percent ?? 0;
  const cpuTemp = cpuPoint?.temp ?? cpuHw?.temperature ?? 0;
  console.log(
    `CPU    ${progressBar(cpuPct)}  ${cpuTemp}°C  ${c.dim(cpuHw?.model ?? "")}`,
  );

  const memPct = memPoint?.used_percent ?? 0;
  const memDetail = memStruct
    ? `${formatBytes(memStruct.used)} / ${formatBytes(memStruct.total)} (缓存 ${formatBytes(memStruct.cache)})`
    : "";
  console.log(`内存   ${progressBar(memPct)}  ${c.dim(memDetail)}`);

  if (fanPoint) {
    console.log(`风扇   ${c.bold(`${fanPoint.speed} RPM`)}`);
  }
  if (netPoint) {
    console.log(
      `网速   ↑ ${c.cyan(formatRate(netPoint.send_rate))}   ↓ ${c.green(formatRate(netPoint.recv_rate))}`,
    );
  }

  console.log("");
  if (storage.volumes.length > 0) {
    printTable(
      ["存储空间", "存储池", "已用 / 总容量", "使用率"],
      storage.volumes.map((v) => {
        const pct = v.total > 0 ? (v.used / v.total) * 100 : 0;
        return [
          v.label,
          v.for_pool,
          `${formatBytes(v.used)} / ${formatBytes(v.total)}`,
          progressBar(pct, 12),
        ];
      }),
    );
    console.log("");
  }

  if (storage.disks.length > 0) {
    printTable(
      ["硬盘", "盘位", "型号", "容量", "温度", "状态"],
      storage.disks.map((d) => {
        const tempStr =
          d.temperature >= 50
            ? c.red(`${d.temperature}°C`)
            : d.temperature >= 42
              ? c.yellow(`${d.temperature}°C`)
              : c.green(`${d.temperature}°C`);
        return [
          `${d.label} (${d.name})`,
          d.slot,
          d.model,
          formatBytes(d.size),
          tempStr,
          d.status === 1 ? c.green("正常") : c.yellow(`状态 ${d.status}`),
        ];
      }),
    );
  }
}

function flattenItems(list: TaskmgrProcessRaw[]): TaskmgrProcessRaw[] {
  const out: TaskmgrProcessRaw[] = [];
  for (const item of list) {
    out.push(item);
  }
  return out;
}

export function registerStatusCommands(program: Command): void {
  // ugnas status
  program
    .command("status")
    .description("查看 NAS 综合运行状态（系统、CPU/温度、内存、风扇、网速、存储与硬盘温度）")
    .option("-w, --watch [seconds]", "持续刷新监控（默认每 3 秒）")
    .action(
      runAction(async (opts, cmd: Command) => {
        const { client, profileName, globalOpts } = createClientFromContext(cmd);

        const fetchOnce = async () => {
          const [machine, stat, storage] = await Promise.all([
            client.getMachineCommon(),
            client.getTaskmgrStatAll(),
            client.getStorageInfo(),
          ]);

          rememberDeviceMetadata(profileName, {
            mac: machine.common.mac?.[0] ?? machine.hardware.net?.[0]?.mac,
            model: machine.common.model,
            nasName: machine.common.nas_name,
          });

          if (globalOpts.json) {
            outputJson({ machine, stat, storage });
            return;
          }
          renderStatusDashboard(machine, stat, storage);
        };

        if (opts.watch !== undefined) {
          const intervalSec =
            typeof opts.watch === "string" ? Math.max(1, Number(opts.watch) || 3) : 3;
          let stopped = false;
          process.once("SIGINT", () => {
            stopped = true;
          });
          while (!stopped) {
            if (!globalOpts.json && process.stdout.isTTY) {
              process.stdout.write("\x1b[2J\x1b[H");
            }
            await fetchOnce();
            if (!globalOpts.json) {
              console.log(c.dim(`\n每 ${intervalSec}s 自动刷新，按 Ctrl+C 退出...`));
            }
            await new Promise((r) => setTimeout(r, intervalSec * 1000));
          }
          return;
        }

        await fetchOnce();
      }),
    );

  // ugnas storage
  program
    .command("storage")
    .description("查看存储卷、存储池与物理硬盘详情")
    .action(
      runAction(async (_opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        const [storage, volumes] = await Promise.all([
          client.getStorageInfo(),
          client.getVolumeList(),
        ]);

        if (globalOpts.json) {
          outputJson({ storage, volumes: volumes.result });
          return;
        }

        console.log(c.bold("存储卷"));
        printTable(
          ["名称", "文件系统", "挂载点", "已用 / 总计", "可用", "健康", "备注"],
          (volumes.result ?? []).map((v) => [
            `${v.label} (${v.name})`,
            v.filesystem,
            v.mntpath,
            `${formatBytes(v.used)} / ${formatBytes(v.total)}`,
            formatBytes(v.available),
            v.health === 0 ? c.green("健康") : c.yellow(`异常(${v.health})`),
            v.describe || "-",
          ]),
        );

        console.log(`\n${c.bold("存储池")}`);
        printTable(
          ["存储池", "RAID 级别", "成员盘"],
          (storage.pools ?? []).map((p) => [
            p.label,
            p.level,
            p.disks.map((d) => `${d.name}(${d.slot})`).join(", "),
          ]),
        );

        console.log(`\n${c.bold("物理硬盘")}`);
        printTable(
          ["名称", "盘位", "品牌", "型号", "容量", "温度", "用途"],
          (storage.disks ?? []).map((d) => [
            `${d.label} (${d.name})`,
            d.slot,
            d.brand,
            d.model,
            formatBytes(d.size),
            `${d.temperature}°C`,
            d.used_for || "-",
          ]),
        );
      }),
    );

  // ugnas ps
  const psCmd = program.command("ps").description("查看与管理 NAS 进程");

  psCmd
    .command("list", { isDefault: true })
    .description("列出当前运行进程（按 CPU 或内存排序）")
    .option("--sort <cpu|mem>", "排序字段", "cpu")
    .option("-n, --limit <count>", "显示前 N 条", "25")
    .action(
      runAction(async (opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        const data = await client.getProcesses();
        const items = flattenItems(data.list ?? []);
        const sortBy = String(opts.sort).toLowerCase() === "mem" ? "mem" : "cpu";
        items.sort((a, b) =>
          sortBy === "mem"
            ? (b.consume?.mem_used_percent ?? 0) - (a.consume?.mem_used_percent ?? 0)
            : (b.consume?.cpu_used_percent ?? 0) - (a.consume?.cpu_used_percent ?? 0),
        );
        const limit = Math.max(1, Number(opts.limit) || 25);
        const sliced = items.slice(0, limit);

        if (globalOpts.json) {
          outputJson({ total: items.length, list: sliced });
          return;
        }
        printTable(
          ["PID", "名称", "CPU%", "内存%", "状态", "可操作"],
          sliced.map((p) => [
            p.pid != null ? String(p.pid) : "-",
            p.name,
            `${(p.consume?.cpu_used_percent ?? 0).toFixed(1)}%`,
            `${(p.consume?.mem_used_percent ?? 0).toFixed(1)}%`,
            p.status || "-",
            p.can_be_operated ? c.green("是") : c.dim("否"),
          ]),
        );
      }),
    );

  psCmd
    .command("stop <pid> <name>")
    .description("终止指定进程")
    .option("-y, --yes", "跳过确认提示", false)
    .action(
      runAction(async (pidStr: string, name: string, opts, cmd: Command) => {
        const pid = Number(pidStr);
        if (!Number.isInteger(pid) || pid <= 0) {
          throw new Error(`Invalid PID: "${pidStr}"`);
        }
        if (!opts.yes && !(await confirmAction(`确认终止进程 ${name} (PID ${pid})?`))) {
          console.log("已取消。");
          return;
        }
        const { client, globalOpts } = createClientFromContext(cmd);
        const res = await client.stopProcess(pid, name);
        if (globalOpts.json) {
          outputJson({ ok: true, pid, name, data: res });
          return;
        }
        console.log(`${c.green("✔")} 已发送终止进程请求: ${name} (PID ${pid})`);
      }),
    );

  psCmd
    .command("restart <pid>")
    .description("重启指定进程")
    .option("-y, --yes", "跳过确认提示", false)
    .action(
      runAction(async (pidStr: string, opts, cmd: Command) => {
        const pid = Number(pidStr);
        if (!Number.isInteger(pid) || pid <= 0) {
          throw new Error(`Invalid PID: "${pidStr}"`);
        }
        if (!opts.yes && !(await confirmAction(`确认重启进程 PID ${pid}?`))) {
          console.log("已取消。");
          return;
        }
        const { client, globalOpts } = createClientFromContext(cmd);
        const res = await client.restartProcess(pid);
        if (globalOpts.json) {
          outputJson({ ok: true, pid, data: res });
          return;
        }
        console.log(`${c.green("✔")} 已发送重启进程请求: PID ${pid}`);
      }),
    );

  // ugnas services
  const svcCmd = program.command("services").description("查看与管理 NAS 系统服务");

  svcCmd
    .command("list", { isDefault: true })
    .description("列出系统服务与资源占用")
    .action(
      runAction(async (_opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        const data = await client.getServices();
        const items = data.list ?? [];

        if (globalOpts.json) {
          outputJson(data);
          return;
        }
        printTable(
          ["App ID", "服务名称", "CPU%", "内存%", "网络上/下行", "可操作"],
          items.map((s) => [
            s.appid || s.app_id || s.id || "-",
            s.name,
            `${(s.consume?.cpu_used_percent ?? 0).toFixed(1)}%`,
            `${(s.consume?.mem_used_percent ?? 0).toFixed(1)}%`,
            `${formatRate(s.consume?.net_send_speed ?? 0)} / ${formatRate(s.consume?.net_recv_speed ?? 0)}`,
            s.can_be_operated ? c.green("是") : c.dim("否"),
          ]),
        );
      }),
    );

  svcCmd
    .command("restart <appId>")
    .description("重启指定服务")
    .option("-y, --yes", "跳过确认提示", false)
    .action(
      runAction(async (appId: string, opts, cmd: Command) => {
        if (!opts.yes && !(await confirmAction(`确认重启服务 ${appId}?`))) {
          console.log("已取消。");
          return;
        }
        const { client, globalOpts } = createClientFromContext(cmd);
        const res = await client.restartService(appId);
        if (globalOpts.json) {
          outputJson({ ok: true, appId, data: res });
          return;
        }
        console.log(`${c.green("✔")} 服务 ${appId} 重启指令已发送`);
      }),
    );

  svcCmd
    .command("stop <appId>")
    .description("停止指定服务")
    .option("-y, --yes", "跳过确认提示", false)
    .action(
      runAction(async (appId: string, opts, cmd: Command) => {
        if (!opts.yes && !(await confirmAction(`确认停止服务 ${appId}?`))) {
          console.log("已取消。");
          return;
        }
        const { client, globalOpts } = createClientFromContext(cmd);
        const res = await client.stopService(appId);
        if (globalOpts.json) {
          outputJson({ ok: true, appId, data: res });
          return;
        }
        console.log(`${c.green("✔")} 服务 ${appId} 停止指令已发送`);
      }),
    );
}
