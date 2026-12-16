#!/usr/bin/env node
import { Command } from "commander";
import { registerAuthCommands } from "./commands/auth.js";
import { registerFsCommands } from "./commands/fs.js";
import { registerHardwareCommands } from "./commands/hardware.js";
import { registerPowerCommands } from "./commands/power.js";
import { registerStatusCommands } from "./commands/status.js";

export function createProgram(): Command {
  const program = new Command();

  program
    .name("ugnas")
    .description("绿联 NAS (UGOS Pro) 命令行控制工具 — 定时开关机、状态监控、电源与硬件管理")
    .version("0.2.0")
    .option("-P, --profile <name>", "指定使用的本地 Profile 名称")
    .option("-H, --host <url>", "临时覆盖 NAS 地址（如 http://nas.local:9999 或 https://nas.local:9443）")
    .option("--json", "以 JSON 格式输出结果", false)
    .option("-k, --insecure", "使用 HTTPS 时忽略自签证书校验");

  registerAuthCommands(program);
  registerStatusCommands(program);
  registerPowerCommands(program);
  registerHardwareCommands(program);
  registerFsCommands(program);

  return program;
}

const isDirectRun =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith("/cli.js") ||
    process.argv[1].endsWith("/cli.ts") ||
    process.argv[1].endsWith("/ugnas") ||
    process.argv[1].endsWith("\\cli.js") ||
    process.argv[1].endsWith("\\ugnas"));

if (isDirectRun) {
  createProgram().parseAsync(process.argv);
}
