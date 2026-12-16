# ugnas-cli

绿联 NAS（UGOS Pro）TypeScript 命令行控制工具，基于 [Commander.js](https://github.com/tj/commander.js) 与 Node 原生 `node:crypto` 实现 UGOS Security V1（HTTP AES-256-GCM + RSA PKCS#1 v1.5 / HTTPS 简化头）协议，零多余加密依赖。

## 安装与构建

```bash
npm install
npm run build
npm link   # 可选：将 ugnas 命令全局软链到 PATH
```

## 快速上手

```bash
# 1. 免登录检测 NAS 是否在线
ugnas ping --host http://nas.local:9999

# 2. 登录（密码交互式隐藏输入，支持 2FA，会话保存在 ~/.config/ugnas/config.json，权限 0600）
ugnas login --host http://nas.local:9999 --user admin

# 3. 查看综合运行状态（支持 --watch 实时刷新与 --json 输出）
ugnas status
ugnas status --watch 3
ugnas status --json
```

## 命令一览

### 认证与配置
- `ugnas ping` — 免登录设备探活
- `ugnas login [-u user] [-p pass] [--otp code] [--email-otp]` — 登录并保存会话与设备 MAC
- `ugnas whoami` — 查看当前登录会话
- `ugnas refresh` — 刷新 Token
- `ugnas logout` — 退出登录并清理本地凭证
- `ugnas config show | use <profile> | set [--host --mac --insecure] | rm <profile>` — 多设备配置管理

### 状态与任务管理
- `ugnas status [-w seconds]` — 型号、版本、运行时长、CPU/温度、内存、风扇转速、网速、存储与硬盘温度
- `ugnas storage` — 存储卷、存储池 RAID 与物理硬盘详情
- `ugnas ps [list --sort cpu|mem -n 25] | stop <pid> <name> | restart <pid>` — 进程查看与控制
- `ugnas services [list] | restart <appId> | stop <appId>` — 系统服务查看与控制

### 电源与定时开关机
- `ugnas power config` — 查看通电自启、WOL、定时开关机与硬盘休眠完整配置
- `ugnas power set [--auto-boot on|off] [--wol on|off] [--schedule on|off] [--disk-sleep on|off] [--disk-sleep-time 20m] [--disk-wake login|rw]` — 增量修改电源配置
- `ugnas power schedule list` — 列出定时开关机计划
- `ugnas power schedule enable | disable` — 开启/关闭定时开关机总开关
- `ugnas power schedule add -a on|off -t HH:mm -d daily|weekdays|weekend|mon-fri|1,3,5 [--enable]` — 新增计划（含冲突检测）
- `ugnas power schedule edit <index> [-a] [-t] [-d]` — 编辑计划
- `ugnas power schedule rm <index>` / `clear` — 删除/清空计划
- `ugnas power reboot [--yes]` — 立即重启
- `ugnas power off [--yes]` — 立即关机
- `ugnas power wake [--mac aa:bb:cc:dd:ee:ff] [--broadcast 255.255.255.255]` — 发送 WOL 魔术包远程开机

### 文件管理与高速 HTTP 传输
- `ugnas fs shares` — 列出所有共享文件夹
- `ugnas fs ls [remotePath] [--all]` — 列出目录内容
- `ugnas fs upload <localPath> <remoteDir> [--name ...] [--mode cover|skip|save] [--resume]` — 高速 HTTP 流式上传（支持进度条与断点续传）
- `ugnas fs download <remotePath> [localDest]` — 高速 HTTP 流式下载（文件或目录）
- `ugnas fs mkdir <remotePath>` / `rename <path> <newName>` / `mv <src> <dstDir>` / `cp <src> <dstDir>` / `rm <paths...> [--forever]` / `df <remotePath>`

### 硬件控制
- `ugnas fan [status] | set mute|auto|full` — 风扇模式
- `ugnas cpu [status] | set performance|balance|save` — CPU 功耗模式
- `ugnas led [status] | on [--brightness 0-100] | off` — LED 指示灯与亮度
- `ugnas buzzer [status] | set [--fan-fault --temp-high --cache-err --startup --shutdown] | mute` — 蜂鸣器
- `ugnas zram [status] | enable | disable [--reboot]` — 内存压缩
- `ugnas ups [status]` — UPS 状态

## 测试

```bash
npm test
npm run typecheck
```

## 安全与说明

- 登录会话与设备元数据保存在本机 `~/.config/ugnas/config.json`（目录权限 `0700`，文件权限 `0600`），可用 `UGNAS_CONFIG_PATH` 自定义路径。
- 本项目为社区开源命令行工具，与绿联（UGREEN）官方无隶属关系。

## License

[MIT](./LICENSE)
