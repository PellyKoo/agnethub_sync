import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { sha256 } from "core";
import { commandExists, expandHome, hashPaths, probeEnv } from "./envProbe";
import { applyFiles, type ApplyWrite } from "./fsApplier";

/**
 * Workspace 端角色：运行在容器扩展宿主。
 * 跨端 RPC 契约（内部命令，由 UI 端经 executeCommand 跨宿主调用）：
 * - agenthub.remote.inspect：探测容器环境 + 目标路径哈希清单；
 * - agenthub.remote.apply：原子写入增量文件包；
 * - agenthub.remote.pullFile：反向拉回容器内文件内容。
 * 路径入参支持 `~` 前缀，由本端展开（UI 端在拿到 homeDir 前即可调用）。
 */
export function activateRemoteRole(context: vscode.ExtensionContext): void {
  void context;
  const home = () => os.homedir();

  const inspect = async (args?: {
    targetPaths?: string[];
    checkBins?: string[];
  }) => {
    const env = probeEnv();
    const missingBins: string[] = [];
    for (const bin of args?.checkBins ?? []) {
      if (!(await commandExists(bin))) missingBins.push(bin);
    }
    const fileHashes = await hashPaths(args?.targetPaths ?? [], home());
    return { ...env, missingBins, fileHashes };
  };

  const apply = async (args?: {
    writes?: ApplyWrite[];
    deletes?: string[];
    backupRoot?: string;
  }) => {
    const backupRoot = args?.backupRoot
      ? expandHome(args.backupRoot, home())
      : path.join(home(), ".agenthub", "backups");
    const writes = (args?.writes ?? []).map((w) => ({
      ...w,
      path: expandHome(w.path, home()),
    }));
    const deletes = (args?.deletes ?? []).map((d) => expandHome(d, home()));
    return applyFiles(writes, deletes, backupRoot);
  };

  const pullFile = async (args?: { path?: string }) => {
    if (!args?.path) throw new Error("pullFile 需要 path 入参");
    const abs = expandHome(args.path, home());
    const content = await fs.promises.readFile(abs, "utf8");
    return { content, sha256: sha256(content) };
  };

  vscode.commands.registerCommand("agenthub.remote.inspect", inspect);
  vscode.commands.registerCommand("agenthub.remote.apply", apply);
  vscode.commands.registerCommand("agenthub.remote.pullFile", pullFile);
}
