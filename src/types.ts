export type TokenWhere = "header" | "url";

export interface NasProfile {
  name: string;
  host: string;
  username?: string;
  token?: string;
  tokenId?: string;
  tokenWhere?: TokenWhere;
  enPublicKey?: string;
  mac?: string;
  model?: string;
  nasName?: string;
  insecure?: boolean;
  updatedAt?: string;
}

export interface UgnasConfigFile {
  version: number;
  defaultProfile: string;
  clientId: string;
  profiles: Record<string, NasProfile>;
}

export interface UgosApiResponse<T = unknown> {
  code: number;
  msg: string;
  data: T;
  time?: number;
}

export interface SystemCheckData {
  status: number;
  model: string;
  color: string;
}

export interface VerifyCheckData {
  init_complete: boolean;
  model_series: string;
  product_series: string;
}

export interface LoginResponseData {
  token?: string;
  api_token?: string;
  token_id?: string;
  auth_type?: string;
  token_where?: string;
  static_token?: string;
  public_key?: string;
  enable_otp?: boolean;
  enable_force_otp?: boolean;
  urgent_email?: string;
  username?: string;
  uid?: number;
  role?: string;
  model?: string;
  nas_name?: string;
  sn?: string;
  session_token?: string;
}

export type PowerSwitchAction = "open" | "close";

export interface PowerTimeSwitch {
  frequency: number[]; // 1=Mon .. 7=Sun
  time: string; // HH:mm
  action: PowerSwitchAction;
}

export interface HardDriveScope {
  excluded_pool_names: string[] | null;
  excluded_disk_devs: string[] | null;
}

export interface HardDriveDiskInfo {
  dev_name: string;
  disk_label: string;
  is_selected: boolean;
  support_idle: boolean;
  disk_role: number;
  not_support_reason: string;
}

export interface HardDrivePoolInfo {
  pool_name: string;
  pool_describe: string;
  pool_label: string;
  is_selected: boolean;
  support_idle: boolean;
  disk_in_pool: HardDriveDiskInfo[];
}

export interface HardDriveTargetInfo {
  pools: HardDrivePoolInfo[];
  free_disks: HardDriveDiskInfo[];
}

export interface PowerConfigData {
  power_boot: boolean;
  wake_on: boolean;
  enable_scheduled_power: boolean;
  time_switches: PowerTimeSwitch[] | null;
  hard_drive_flag: boolean;
  hard_drive_unit: "M" | "H" | string;
  hard_drive_time: number;
  hard_drive_strategy: number; // 1=login, 2=rw
  hard_drive_target_info?: HardDriveTargetInfo;
  hard_drive_scope: HardDriveScope;
  usb_hard_drive_flag: boolean;
  usb_hard_drive_unit: "M" | "H" | string;
  usb_hard_drive_time: number;
  usb_hard_drive_strategy: number;
  usb_hard_drive_target_info?: HardDriveTargetInfo;
  usb_hard_drive_scope: HardDriveScope;
  enable_hard_drive_sleep_log: boolean;
  storage_running?: boolean;
}

export interface PowerStartPayload {
  power_boot: boolean;
  wake_on: boolean;
  hard_drive_flag: boolean;
  hard_drive_unit: string;
  hard_drive_time: number;
  hard_drive_strategy: number;
  hard_drive_scope: {
    excluded_pool_names: string[];
    excluded_disk_devs: string[];
  };
  usb_hard_drive_flag: boolean;
  usb_hard_drive_unit: string;
  usb_hard_drive_time: number;
  usb_hard_drive_strategy: number;
  usb_hard_drive_scope: {
    excluded_pool_names: string[];
    excluded_disk_devs: string[];
  };
  time_switches: PowerTimeSwitch[];
  enable_hard_drive_sleep_log: boolean;
  enable_scheduled_power: boolean;
}

export interface MachineCommonData {
  common: {
    nas_name: string;
    uglink_id?: string;
    model: string;
    serial: string;
    color: string;
    mac: string[];
    system_version: string;
    run_time: number;
    last_turn_on_time: string;
    last_turn_on_timestamp: number;
    product_series?: string;
    model_series?: string;
  };
  hardware: {
    cpu: Array<{
      model: string;
      ghz: number;
      core: number;
      thread: number;
      temperature: number;
    }>;
    mem: Array<{
      manufacturer: string;
      model: string;
      size: number;
      mhz: string;
      is_ecc: boolean;
    }>;
    net: Array<{
      label: string;
      model: string;
      ip: string;
      mac: string;
      speed: number;
      duplex: string;
      mtu: number;
      mask: string;
    }>;
  };
}

export interface StorageInfoData {
  volumes: Array<{
    label: string;
    total: number;
    used: number;
    for_pool: string;
  }>;
  pools: Array<{
    label: string;
    level: string;
    disks: Array<{
      name: string;
      slot: string;
      size: number;
      status: number;
      disk_type: number;
    }>;
  }>;
  disks: Array<{
    name: string;
    slot: string;
    model: string;
    size: number;
    status: number;
    temperature: number;
    used_for: string;
    label: string;
    brand: string;
  }>;
}

export interface StorageVolumeItem {
  name: string;
  label: string;
  device: string;
  filesystem: string;
  uuid: string;
  health: number;
  hostname: string;
  total: number;
  used: number;
  available: number;
  mntpath: string;
  poolname: string;
  status: number;
  describe?: string;
}

export interface TaskmgrStatAllData {
  overview: {
    cpu: Array<{ time: number; used_percent: number; temp: number }>;
    gpu?: Array<{ time: number; used_percent: number; temp: number; gpu_name: string }>;
    mem: Array<{ time: number; used_percent: number }>;
    net: Array<{ time: number; send_rate: number; recv_rate: number }>;
    disk: Array<{ time: number; read_rate: number; write_rate: number; used_percent: number }>;
    volume: Array<{ time: number; read_rate: number; write_rate: number; used_percent: number }>;
    cpu_fan: Array<{ speed: number; status: number }>;
    device_fan: Array<{ speed: number; status: number }>;
  };
  mem: {
    series: Array<{ time: number; used_percent: number }>;
    structure: {
      total: number;
      used: number;
      free: number;
      share: number;
      cache: number;
    };
  };
  net: {
    series: Array<{
      time: number;
      name: string;
      send_rate: number;
      recv_rate: number;
      label: string;
    }>;
  };
  disk: {
    series: Array<{
      time: number;
      name: string;
      read_rate: number;
      write_rate: number;
      used_percent: number;
      label: string;
      status: number;
      temperature: number;
      size: number;
      interface_type: string;
      activate: boolean;
    }>;
  };
  volume: {
    series: Array<{
      time: number;
      name: string;
      read_rate: number;
      write_rate: number;
      used_percent: number;
      label: string;
    }>;
  };
  timestamp: number;
  duration: number;
}

export interface TaskmgrProcessRaw {
  id?: string;
  pid?: number;
  name: string;
  status?: string;
  appid?: string;
  app_id?: string;
  desc?: string;
  can_be_operated?: boolean;
  consume: {
    cpu_used_percent: number;
    gpu_used_percent?: number;
    mem_used_percent: number;
    net_send_speed?: number;
    net_recv_speed?: number;
    disk_read_speed?: number;
    disk_write_speed?: number;
  };
  core_processes?: TaskmgrProcessRaw[];
}

export interface FanConfigData {
  mode: number; // 1=mute, 2=auto, 3=full, 4=custom
  result?: number;
  support_custom: boolean;
  has_sys_fan: boolean;
  has_cpu_fan: boolean;
}

export interface CpuConfigData {
  frequency: number; // 0=highPerformance, 1=balance, 2=save
  isSupport: number;
}

export interface LedConfigData {
  mode: string;
  info: Array<{
    days: number[];
    timeConfig: Array<{
      time: number[];
      bright: number;
    }>;
  }>;
  model: string;
  status: number; // 1=on, 0=off
}

export interface BuzzerConfigData {
  fan_fault: number;
  cache_exception: number;
  system_startup: number;
  system_shutdown: number;
  temperature_too_high: number;
}

export interface ZramConfigData {
  enable: boolean;
}

export interface UpsConfigData {
  status: boolean;
  type: number;
  usb_ups_connected: boolean;
  snmp_ups_connected: boolean;
  nut_ups_connected: boolean;
  ups_info?: {
    supplier: string;
    product_mode: string;
    battery_capacity: string;
    battery_capacity_low: string;
    estimate_supply_time: number;
    enter_standby_time: number;
    auto_shutdown_time: number;
  };
}

export type DuplicateActionType = 0 | 1 | 3; // 0=skip, 1=cover, 3=save

export interface FileShareItem {
  id: number;
  path: string;
  name: string;
  filesystem: string;
  owner: string;
  ctime: number;
  mtime: number;
  permission_mask: number;
  is_mount: boolean;
}

export interface FileEntryItem {
  path: string;
  name: string;
  size: number;
  takes_space?: number;
  ext?: string;
  file_type: number; // 1 = directory, 0 = file
  ctime: number;
  mtime: number;
  atime?: number;
  owner?: string;
  owner_name?: string;
  permission_mask?: number;
  intranet_share_id?: number;
}

export interface DirFileListV2Data {
  right_files: {
    status: number;
    total: number;
    top_path: string;
    files: FileEntryItem[] | null;
  };
  status: number;
}

export interface TransferProgress {
  transferred: number;
  total: number;
  bytesPerSec: number;
  elapsedMs: number;
}

export interface TransferResult {
  localPath: string;
  remotePath: string;
  bytes: number;
  elapsedMs: number;
  bytesPerSec: number;
  resumedFrom?: number;
}

