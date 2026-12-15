import readline from "node:readline";
import type { PowerSwitchAction, PowerTimeSwitch } from "../types.js";

const useColor = (): boolean =>
  process.stdout.isTTY && !process.env.NO_COLOR && process.env.TERM !== "dumb";

const wrap = (code: string, text: string): string => (useColor() ? `\x1b[${code}m${text}\x1b[0m` : text);

export const c = {
  bold: (s: string) => wrap("1", s),
  dim: (s: string) => wrap("2", s),
  red: (s: string) => wrap("31", s),
  green: (s: string) => wrap("32", s),
  yellow: (s: string) => wrap("33", s),
  blue: (s: string) => wrap("34", s),
  cyan: (s: string) => wrap("36", s),
};

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let idx = 0;
  let value = bytes;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value >= 100 || idx === 0 ? value.toFixed(0) : value.toFixed(2)} ${units[idx]}`;
}

export function formatRate(bytesPerSec: number): string {
  return `${formatBytes(Math.max(0, bytesPerSec))}/s`;
}

export function formatDuration(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return "-";
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = Math.floor(totalSeconds % 60);
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}天`);
  if (hours > 0 || days > 0) parts.push(`${hours}小时`);
  if (mins > 0 || hours > 0 || days > 0) parts.push(`${mins}分`);
  if (parts.length === 0) parts.push(`${secs}秒`);
  return parts.join(" ");
}

export function progressBar(percent: number, width = 16): string {
  const clamped = Math.max(0, Math.min(100, percent));
  const filled = Math.round((clamped / 100) * width);
  const bar = "█".repeat(filled) + "░".repeat(width - filled);
  const colored = clamped >= 85 ? c.red(bar) : clamped >= 65 ? c.yellow(bar) : c.green(bar);
  return `[${colored}] ${clamped.toFixed(1)}%`;
}

const DAY_NAMES_ZH: Record<number, string> = {
  1: "周一",
  2: "周二",
  3: "周三",
  4: "周四",
  5: "周五",
  6: "周六",
  7: "周日",
};

const DAY_TOKEN_MAP: Record<string, number> = {
  "1": 1,
  mon: 1,
  monday: 1,
  周一: 1,
  一: 1,
  "2": 2,
  tue: 2,
  tues: 2,
  tuesday: 2,
  周二: 2,
  二: 2,
  "3": 3,
  wed: 3,
  wednesday: 3,
  周三: 3,
  三: 3,
  "4": 4,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  周四: 4,
  四: 4,
  "5": 5,
  fri: 5,
  friday: 5,
  周五: 5,
  五: 5,
  "6": 6,
  sat: 6,
  saturday: 6,
  周六: 6,
  六: 6,
  "7": 7,
  "0": 7,
  sun: 7,
  sunday: 7,
  周日: 7,
  周天: 7,
  日: 7,
};

/**
 * Parse flexible day expressions:
 * - "daily" | "everyday" | "all" | "每天" -> [1,2,3,4,5,6,7]
 * - "weekdays" | "workdays" | "工作日" -> [1,2,3,4,5]
 * - "weekend" | "weekends" | "周末" -> [6,7]
 * - "mon-fri" | "1-5" | "mon,wed,fri" | "1,3,5" | "周一,周三"
 */
export function parseDaysSpec(input: string): number[] {
  const normalized = input.trim().toLowerCase();
  if (!normalized) {
    throw new Error("Days specification cannot be empty");
  }
  if (["daily", "everyday", "every", "all", "每天", "*"].includes(normalized)) {
    return [1, 2, 3, 4, 5, 6, 7];
  }
  if (["weekdays", "weekday", "workdays", "workday", "工作日"].includes(normalized)) {
    return [1, 2, 3, 4, 5];
  }
  if (["weekend", "weekends", "周末"].includes(normalized)) {
    return [6, 7];
  }

  const days = new Set<number>();
  for (const part of normalized.split(/[,，\s]+/).filter(Boolean)) {
    if (part.includes("-")) {
      const [startRaw, endRaw] = part.split("-");
      const start = DAY_TOKEN_MAP[startRaw];
      const end = DAY_TOKEN_MAP[endRaw];
      if (!start || !end) {
        throw new Error(`Invalid day range: "${part}"`);
      }
      if (start <= end) {
        for (let d = start; d <= end; d += 1) days.add(d);
      } else {
        for (let d = start; d <= 7; d += 1) days.add(d);
        for (let d = 1; d <= end; d += 1) days.add(d);
      }
    } else {
      const d = DAY_TOKEN_MAP[part];
      if (!d) {
        throw new Error(
          `Invalid day "${part}". Use daily, weekdays, weekend, 1-7, mon-fri, or comma-separated values.`,
        );
      }
      days.add(d);
    }
  }

  if (days.size === 0) {
    throw new Error(`No valid days parsed from "${input}"`);
  }
  return Array.from(days).sort((a, b) => a - b);
}

export function formatDaysZh(frequency: number[]): string {
  const sorted = [...new Set(frequency)].sort((a, b) => a - b);
  const key = sorted.join(",");
  if (key === "1,2,3,4,5,6,7") return "每天";
  if (key === "1,2,3,4,5") return "工作日 (周一至周五)";
  if (key === "6,7") return "周末 (周六、周日)";
  return sorted.map((d) => DAY_NAMES_ZH[d] ?? String(d)).join("、");
}

export function parseTimeHHmm(input: string): string {
  const m = input.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) {
    throw new Error(`Invalid time "${input}". Expected 24-hour HH:mm format (e.g. 02:00, 23:30).`);
  }
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    throw new Error(`Time out of range: "${input}". Expected 00:00..23:59.`);
  }
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

export function parsePowerAction(input: string): PowerSwitchAction {
  const v = input.trim().toLowerCase();
  if (["open", "on", "boot", "start", "poweron", "开机"].includes(v)) return "open";
  if (["close", "off", "shutdown", "poweroff", "stop", "关机"].includes(v)) return "close";
  throw new Error(`Invalid action "${input}". Use on/open (开机) or off/close (关机).`);
}

export function parseOnOff(input: string): boolean {
  const v = input.trim().toLowerCase();
  if (["on", "true", "1", "yes", "enable", "enabled", "开"].includes(v)) return true;
  if (["off", "false", "0", "no", "disable", "disabled", "关"].includes(v)) return false;
  throw new Error(`Invalid boolean "${input}". Use on/off or true/false.`);
}

export function parseSleepDuration(input: string): { time: number; unit: "M" | "H" } {
  const v = input.trim().toLowerCase();
  const valid: Record<string, { time: number; unit: "M" | "H" }> = {
    "10": { time: 10, unit: "M" },
    "10m": { time: 10, unit: "M" },
    "20": { time: 20, unit: "M" },
    "20m": { time: 20, unit: "M" },
    "30": { time: 30, unit: "M" },
    "30m": { time: 30, unit: "M" },
    "1h": { time: 1, unit: "H" },
    "60m": { time: 1, unit: "H" },
    "2h": { time: 2, unit: "H" },
    "120m": { time: 2, unit: "H" },
    "3h": { time: 3, unit: "H" },
    "180m": { time: 3, unit: "H" },
  };
  const found = valid[v];
  if (!found) {
    throw new Error(
      `Unsupported disk sleep duration "${input}". UGOS Pro supports: 10m, 20m, 30m, 1h, 2h, 3h.`,
    );
  }
  return found;
}

/**
 * Check if any two scheduled power rules conflict on the exact same (day, HH:mm).
 * Matches UGOS frontend `isSameTimeSwitches`.
 */
export function findScheduleConflict(
  switches: PowerTimeSwitch[],
): { day: number; time: string } | null {
  const seen = new Set<string>();
  for (const rule of switches) {
    for (const day of rule.frequency) {
      const key = `${day}@${rule.time}`;
      if (seen.has(key)) {
        return { day, time: rule.time };
      }
      seen.add(key);
    }
  }
  return null;
}

export function printTable(headers: string[], rows: string[][]): void {
  const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
  const displayWidth = (s: string) => {
    let w = 0;
    for (const ch of stripAnsi(s)) {
      const code = ch.codePointAt(0) ?? 0;
      w += code > 0x2e80 ? 2 : 1;
    }
    return w;
  };
  const padRight = (s: string, target: number) => s + " ".repeat(Math.max(0, target - displayWidth(s)));

  const widths = headers.map((h, i) =>
    Math.max(displayWidth(h), ...rows.map((r) => displayWidth(r[i] ?? ""))),
  );

  console.log(headers.map((h, i) => c.bold(padRight(h, widths[i]))).join("  "));
  console.log(widths.map((w) => c.dim("─".repeat(w))).join("  "));
  for (const row of rows) {
    console.log(row.map((cell, i) => padRight(cell ?? "", widths[i])).join("  "));
  }
}

export async function promptLine(question: string): Promise<string> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

export async function promptPassword(question: string): Promise<string> {
  if (!process.stdin.isTTY) {
    return promptLine(question);
  }
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    stdout.write(question);
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();

    let value = "";
    const onData = (buf: Buffer) => {
      const ch = buf.toString("utf8");
      if (ch === "\r" || ch === "\n") {
        cleanup();
        stdout.write("\n");
        resolve(value);
      } else if (ch === "\u0003") {
        cleanup();
        stdout.write("\n");
        reject(new Error("Aborted by user"));
      } else if (ch === "\u007f" || ch === "\b") {
        if (value.length > 0) {
          value = value.slice(0, -1);
          stdout.write("\b \b");
        }
      } else {
        value += ch;
        stdout.write("*");
      }
    };
    const cleanup = () => {
      stdin.removeListener("data", onData);
      stdin.setRawMode(Boolean(wasRaw));
      stdin.pause();
    };
    stdin.on("data", onData);
  });
}

export async function confirmAction(question: string): Promise<boolean> {
  const answer = await promptLine(`${question} [y/N]: `);
  return ["y", "yes"].includes(answer.toLowerCase());
}
