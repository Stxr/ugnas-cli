import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildPowerStartPayload } from "../src/client/ugos.js";
import {
  findScheduleConflict,
  formatDaysZh,
  parseDaysSpec,
  parseOnOff,
  parsePowerAction,
  parseSleepDuration,
  parseTimeHHmm,
} from "../src/format/display.js";
import type { PowerConfigData } from "../src/types.js";

describe("Schedule & power argument parsers", () => {
  it("parses weekday expressions flexibly", () => {
    assert.deepEqual(parseDaysSpec("daily"), [1, 2, 3, 4, 5, 6, 7]);
    assert.deepEqual(parseDaysSpec("每天"), [1, 2, 3, 4, 5, 6, 7]);
    assert.deepEqual(parseDaysSpec("weekdays"), [1, 2, 3, 4, 5]);
    assert.deepEqual(parseDaysSpec("weekend"), [6, 7]);
    assert.deepEqual(parseDaysSpec("mon-fri"), [1, 2, 3, 4, 5]);
    assert.deepEqual(parseDaysSpec("fri-mon"), [1, 5, 6, 7]);
    assert.deepEqual(parseDaysSpec("1,3,5"), [1, 3, 5]);
    assert.deepEqual(parseDaysSpec("周一,周三,周日"), [1, 3, 7]);
    assert.throws(() => parseDaysSpec("funday"));
  });

  it("formats weekday arrays in Chinese", () => {
    assert.equal(formatDaysZh([1, 2, 3, 4, 5, 6, 7]), "每天");
    assert.equal(formatDaysZh([1, 2, 3, 4, 5]), "工作日 (周一至周五)");
    assert.equal(formatDaysZh([6, 7]), "周末 (周六、周日)");
    assert.equal(formatDaysZh([5, 1, 3]), "周一、周三、周五");
  });

  it("validates HH:mm time, action, boolean, and sleep duration", () => {
    assert.equal(parseTimeHHmm("2:05"), "02:05");
    assert.equal(parseTimeHHmm("23:59"), "23:59");
    assert.throws(() => parseTimeHHmm("24:00"));
    assert.throws(() => parseTimeHHmm("12:60"));

    assert.equal(parsePowerAction("on"), "open");
    assert.equal(parsePowerAction("开机"), "open");
    assert.equal(parsePowerAction("off"), "close");
    assert.equal(parsePowerAction("关机"), "close");
    assert.throws(() => parsePowerAction("sleep"));

    assert.equal(parseOnOff("on"), true);
    assert.equal(parseOnOff("off"), false);
    assert.throws(() => parseOnOff("maybe"));

    assert.deepEqual(parseSleepDuration("20m"), { time: 20, unit: "M" });
    assert.deepEqual(parseSleepDuration("2h"), { time: 2, unit: "H" });
    assert.throws(() => parseSleepDuration("15m"));
  });

  it("detects exact (day, HH:mm) conflicts across rules", () => {
    assert.equal(
      findScheduleConflict([
        { frequency: [1, 2, 3, 4, 5], time: "08:00", action: "open" },
        { frequency: [6, 7], time: "08:00", action: "open" },
        { frequency: [1, 2, 3, 4, 5, 6, 7], time: "02:00", action: "close" },
      ]),
      null,
    );

    assert.deepEqual(
      findScheduleConflict([
        { frequency: [1, 2, 3, 4, 5], time: "02:00", action: "close" },
        { frequency: [5, 6, 7], time: "02:00", action: "open" },
      ]),
      { day: 5, time: "02:00" },
    );
  });

  it("builds complete POST /power/start payload preserving excluded pools/disks", () => {
    const cfg: PowerConfigData = {
      power_boot: true,
      wake_on: true,
      enable_scheduled_power: true,
      time_switches: [{ frequency: [7, 1, 2], time: "02:00", action: "close" }],
      hard_drive_flag: true,
      hard_drive_unit: "M",
      hard_drive_time: 20,
      hard_drive_strategy: 1,
      hard_drive_target_info: {
        pools: [
          {
            pool_name: "pool1",
            pool_describe: "",
            pool_label: "存储池1",
            is_selected: true,
            support_idle: true,
            disk_in_pool: [],
          },
          {
            pool_name: "pool2",
            pool_describe: "",
            pool_label: "存储池2",
            is_selected: false,
            support_idle: false, // NVMe does not support idle -> should NOT be excluded
            disk_in_pool: [],
          },
          {
            pool_name: "pool4",
            pool_describe: "",
            pool_label: "存储池4",
            is_selected: false,
            support_idle: true, // supports idle & unchecked -> excluded
            disk_in_pool: [],
          },
        ],
        free_disks: [],
      },
      hard_drive_scope: { excluded_pool_names: null, excluded_disk_devs: null },
      usb_hard_drive_flag: false,
      usb_hard_drive_unit: "M",
      usb_hard_drive_time: 0,
      usb_hard_drive_strategy: 1,
      usb_hard_drive_scope: { excluded_pool_names: null, excluded_disk_devs: null },
      enable_hard_drive_sleep_log: true,
    };

    const payload = buildPowerStartPayload(cfg);
    assert.deepEqual(payload.hard_drive_scope, {
      excluded_pool_names: ["pool4"],
      excluded_disk_devs: [],
    });
    assert.equal(payload.usb_hard_drive_time, 10); // 0 normalized to 10 like frontend
    assert.deepEqual(payload.time_switches[0].frequency, [1, 2, 7]);
  });
});
