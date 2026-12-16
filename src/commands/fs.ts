import type { Command } from "commander";
import {
  c,
  confirmAction,
  formatBytes,
  formatRate,
  printTable,
  progressBar,
} from "../format/display.js";
import type { DuplicateActionType, FileEntryItem, TransferProgress } from "../types.js";
import { createClientFromContext, outputJson, runAction } from "./context.js";

function parseDuplicateMode(input: string): DuplicateActionType {
  const v = input.trim().toLowerCase();
  if (["skip", "0", "跳过"].includes(v)) return 0;
  if (["cover", "overwrite", "1", "覆盖"].includes(v)) return 1;
  if (["save", "keep", "both", "3", "保留"].includes(v)) return 3;
  throw new Error(`Invalid duplicate mode "${input}". Use cover (覆盖), skip (跳过), or save (保留两者).`);
}

function formatUnixTime(sec: number): string {
  if (!sec) return "-";
  const d = new Date(sec * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function createInlineProgressRenderer(enabled: boolean): {
  onProgress: (p: TransferProgress) => void;
  finish: () => void;
} {
  let printed = false;
  return {
    onProgress(p: TransferProgress) {
      if (!enabled) return;
      printed = true;
      if (p.total > 0) {
        const pct = (p.transferred / p.total) * 100;
        const remainBytes = Math.max(0, p.total - p.transferred);
        const etaSec = p.bytesPerSec > 0 ? remainBytes / p.bytesPerSec : 0;
        const etaText = etaSec >= 1 ? `ETA ${etaSec.toFixed(1)}s` : "ETA <1s";
        process.stdout.write(
          `\r${progressBar(pct, 18)}  ${c.cyan(formatRate(p.bytesPerSec))}  ${formatBytes(p.transferred)} / ${formatBytes(p.total)}  ${c.dim(etaText)}   `,
        );
      } else {
        process.stdout.write(
          `\r已传输 ${formatBytes(p.transferred)}  ${c.cyan(formatRate(p.bytesPerSec))}   `,
        );
      }
    },
    finish() {
      if (printed) {
        process.stdout.write("\n");
      }
    },
  };
}

export function registerFsCommands(program: Command): void {
  const fsCmd = program
    .command("fs")
    .description("文件管理与高速 HTTP 流式上传/下载（直连白名单接口，跑满 2.5GbE）");

  // ugnas fs shares
  fsCmd
    .command("shares")
    .description("列出 NAS 所有共享文件夹")
    .action(
      runAction(async (_opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        const data = await client.getShareList();
        const items = data.result ?? [];
        if (globalOpts.json) {
          outputJson(items);
          return;
        }
        printTable(
          ["名称", "路径", "文件系统", "所有者", "修改时间"],
          items.map((s) => [
            c.cyan(s.name),
            s.path,
            s.filesystem || "-",
            s.owner || "-",
            formatUnixTime(s.mtime),
          ]),
        );
      }),
    );

  // ugnas fs ls [remotePath]
  fsCmd
    .command("ls [remotePath]")
    .description("列出指定目录的文件和子目录（省略路径时列出共享目录）")
    .option("--page <n>", "页码", "1")
    .option("-n, --limit <count>", "每页条数", "100")
    .option("-a, --all", "自动拉取全部分页", false)
    .action(
      runAction(async (remotePath: string | undefined, opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);

        if (!remotePath) {
          const data = await client.getShareList();
          const shares = data.result ?? [];
          if (globalOpts.json) {
            outputJson({ path: "/", shares });
            return;
          }
          printTable(
            ["类型", "名称", "路径", "文件系统", "修改时间"],
            shares.map((s) => [
              c.cyan("DIR "),
              s.name,
              s.path,
              s.filesystem || "-",
              formatUnixTime(s.mtime),
            ]),
          );
          return;
        }

        const page = Math.max(1, Number(opts.page) || 1);
        const limit = Math.max(1, Number(opts.limit) || 100);
        const files: FileEntryItem[] = [];
        let total = 0;

        if (opts.all) {
          let curPage = 1;
          while (true) {
            const res = await client.listDir(remotePath, { page: curPage, limit });
            const batch = res.right_files?.files ?? [];
            total = res.right_files?.total ?? batch.length;
            files.push(...batch);
            if (batch.length < limit || files.length >= total) break;
            curPage += 1;
          }
        } else {
          const res = await client.listDir(remotePath, { page, limit });
          total = res.right_files?.total ?? 0;
          files.push(...(res.right_files?.files ?? []));
        }

        if (globalOpts.json) {
          outputJson({ path: remotePath, total, count: files.length, files });
          return;
        }

        console.log(`${c.bold(remotePath)}（共 ${total} 项${files.length < total ? `，当前显示 ${files.length} 项` : ""}）`);
        if (files.length === 0) {
          console.log(c.dim("  (空目录)"));
          return;
        }
        printTable(
          ["类型", "大小", "修改时间", "名称"],
          files.map((f) => [
            f.file_type === 1 ? c.cyan("DIR ") : "FILE",
            f.file_type === 1 ? "-" : formatBytes(f.size),
            formatUnixTime(f.mtime),
            f.file_type === 1 ? c.cyan(`${f.name}/`) : f.name,
          ]),
        );
      }),
    );

  // ugnas fs upload <localPath> <remoteDir>
  fsCmd
    .command("upload <localPath> <remoteDir>")
    .aliases(["up", "put"])
    .description("通过 HTTP 流式接口高速上传本地文件到 NAS 目录")
    .option("--name <filename>", "指定远端保存文件名（默认与本地一致）")
    .option("-m, --mode <cover|skip|save>", "重名处理策略：cover(覆盖) | skip(跳过) | save(保留两者)", "cover")
    .option("-r, --resume", "启用断点续传（查询 NAS 已有分片继续传输）", false)
    .action(
      runAction(async (localPath: string, remoteDir: string, opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        const actionType = parseDuplicateMode(opts.mode);
        const showProgress = Boolean(process.stdout.isTTY && !globalOpts.json);
        const progress = createInlineProgressRenderer(showProgress);

        const result = await client.uploadFile(localPath, remoteDir, {
          remoteName: opts.name,
          actionType,
          resume: Boolean(opts.resume),
          onProgress: progress.onProgress,
        });
        progress.finish();

        if (globalOpts.json) {
          outputJson({
            ok: true,
            ...result,
            mbPerSec: Number((result.bytesPerSec / (1024 * 1024)).toFixed(2)),
          });
          return;
        }

        console.log(
          `${c.green("✔")} 上传完成: ${c.cyan(result.remotePath)} ` +
            `(${formatBytes(result.bytes)}, ${(result.elapsedMs / 1000).toFixed(2)}s, ${c.bold(formatRate(result.bytesPerSec))})` +
            (result.resumedFrom ? c.dim(` [续传自 ${formatBytes(result.resumedFrom)}]`) : ""),
        );
      }),
    );

  // ugnas fs download <remotePath> [localDest]
  fsCmd
    .command("download <remotePath> [localDest]")
    .aliases(["down", "dl", "get"])
    .description("通过 HTTP 流式接口高速下载 NAS 文件或目录（目录会自动打包为 zip）")
    .action(
      runAction(async (remotePath: string, localDest: string | undefined, _opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        const showProgress = Boolean(process.stdout.isTTY && !globalOpts.json);
        const progress = createInlineProgressRenderer(showProgress);

        const result = await client.downloadFiles([remotePath], localDest, {
          onProgress: progress.onProgress,
        });
        progress.finish();

        if (globalOpts.json) {
          outputJson({
            ok: true,
            ...result,
            mbPerSec: Number((result.bytesPerSec / (1024 * 1024)).toFixed(2)),
          });
          return;
        }

        console.log(
          `${c.green("✔")} 下载完成: ${c.cyan(result.localPath)} ` +
            `(${formatBytes(result.bytes)}, ${(result.elapsedMs / 1000).toFixed(2)}s, ${c.bold(formatRate(result.bytesPerSec))})`,
        );
      }),
    );

  // ugnas fs mkdir <remotePath>
  fsCmd
    .command("mkdir <remotePath>")
    .description("在 NAS 上创建目录")
    .option("--no-parents", "禁用递归创建父目录")
    .action(
      runAction(async (remotePath: string, opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        const data = await client.createFolder(remotePath, { recursive: Boolean(opts.parents) });
        if (globalOpts.json) {
          outputJson({ ok: true, path: remotePath, data });
          return;
        }
        console.log(`${c.green("✔")} 已创建目录: ${c.cyan(remotePath)}`);
      }),
    );

  // ugnas fs rename <remotePath> <newName>
  fsCmd
    .command("rename <remotePath> <newName>")
    .description("重命名 NAS 文件或目录")
    .action(
      runAction(async (remotePath: string, newName: string, _opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        const data = await client.renamePath(remotePath, newName);
        if (globalOpts.json) {
          outputJson({ ok: true, path: remotePath, newName, data });
          return;
        }
        console.log(`${c.green("✔")} 已重命名: ${remotePath} -> ${c.cyan(newName)}`);
      }),
    );

  // ugnas fs mv <src> <dstDir>
  fsCmd
    .command("mv <src> <dstDir>")
    .description("移动 NAS 文件或目录到目标目录")
    .option("-m, --mode <cover|skip|save>", "重名处理策略", "cover")
    .action(
      runAction(async (src: string, dstDir: string, opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        const data = await client.copyOrMovePaths([src], dstDir, {
          move: true,
          actionType: parseDuplicateMode(opts.mode),
        });
        if (globalOpts.json) {
          outputJson({ ok: true, src, dstDir, data });
          return;
        }
        console.log(`${c.green("✔")} 已移动: ${src} -> ${c.cyan(dstDir)}`);
      }),
    );

  // ugnas fs cp <src> <dstDir>
  fsCmd
    .command("cp <src> <dstDir>")
    .description("在 NAS 内部复制文件或目录到目标目录")
    .option("-m, --mode <cover|skip|save>", "重名处理策略", "cover")
    .action(
      runAction(async (src: string, dstDir: string, opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        const data = await client.copyOrMovePaths([src], dstDir, {
          move: false,
          actionType: parseDuplicateMode(opts.mode),
        });
        if (globalOpts.json) {
          outputJson({ ok: true, src, dstDir, data });
          return;
        }
        console.log(`${c.green("✔")} 已复制: ${src} -> ${c.cyan(dstDir)}`);
      }),
    );

  // ugnas fs rm <remotePaths...>
  fsCmd
    .command("rm <remotePaths...>")
    .description("删除 NAS 文件或目录（默认移入回收站，加 --forever 永久删除）")
    .option("--forever", "永久删除（不经过回收站）", false)
    .option("-y, --yes", "跳过确认提示", false)
    .action(
      runAction(async (remotePaths: string[], opts, cmd: Command) => {
        if (!opts.yes) {
          const actionText = opts.forever ? "永久删除" : "删除";
          if (!(await confirmAction(`确认${actionText} ${remotePaths.join(", ")}?`))) {
            console.log("已取消。");
            return;
          }
        }
        const { client, globalOpts } = createClientFromContext(cmd);
        const data = await client.deletePaths(remotePaths, { forever: Boolean(opts.forever) });
        if (globalOpts.json) {
          outputJson({ ok: true, paths: remotePaths, forever: Boolean(opts.forever), data });
          return;
        }
        console.log(
          `${c.green("✔")} 已${opts.forever ? "永久删除" : "删除"}: ${remotePaths.join(", ")}`,
        );
      }),
    );

  // ugnas fs df <remotePath>
  fsCmd
    .command("df <remotePath>")
    .description("查看指定 NAS 路径所在卷的可用空间")
    .action(
      runAction(async (remotePath: string, _opts, cmd: Command) => {
        const { client, globalOpts } = createClientFromContext(cmd);
        const data = await client.getPathFreeSize(remotePath);
        if (globalOpts.json) {
          outputJson({ path: remotePath, freeBytes: data.result });
          return;
        }
        console.log(`${c.bold(remotePath)} 可用空间: ${c.green(formatBytes(data.result))}`);
      }),
    );
}
