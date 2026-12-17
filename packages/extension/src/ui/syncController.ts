import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { sha256, normalizeHome } from "core";
import {
  buildPullPlan,
  buildSyncPlan,
  pickProfile,
  sourceFileForRemotePath,
  type InspectInfo,
} from "./planBuilder";
import {
  findSecretKeys,
  readSource,
  resolveSourceRoot,
  stdioCommands,
  type SourceBundle,
} from "./sourceProvider";
import { SecretManager } from "./secretManager";

const STATE_KEY = "agenthub.baselines";
const INSPECT_CMD = "agenthub.remote.inspect";
const APPLY_CMD = "agenthub.remote.apply";
const PULL_FILE_CMD = "agenthub.remote.pullFile";

/** 全部可能被写入的容器路径（`~` 由远端展开；编译产物按需取用） */
const INSPECT_TARGET_PATHS = [
  "~/.gemini/config/skills",
  "~/.gemini/antigravity/mcp_config.json",
  "~/.claude/skills",
  "~/.claude/mcp.json",
  "~/.codex/skills",
  "~/.codex/config.toml",
];

export interface SyncOutcome {
  applied: number;
  deleted: number;
  unchanged: number;
  conflicts: number;
  homeDir: string;
}

export interface PullOutcome {
  pulled: number;
  newFiles: number;
  conflicts: number;
  overrides: number;
  keptLocal: number;
  remoteGone: number;
  snapshots: number;
  homeDir: string;
}

interface ConflictWrite {
  path: string;
  content: string;
}

interface ConflictPull {
  remotePath: string;
  localPath: string;
  content: string;
  remoteHash: string;
}

/** 远端 ↔ 真源编译产物的 Diff 视图内容（virtual document） */
const DIFF_SCHEME = "agenthub-diff";
const diffContents = new Map<string, string>();

export class DiffContentProvider implements vscode.TextDocumentContentProvider {
  provideTextDocumentContent(uri: vscode.Uri): string {
    return diffContents.get(uri.path.slice(1)) ?? "";
  }
}

/**
 * 快照脱敏：把容器配置中的明文密钥值还原为 ${secret:KEY}、
 * 已渲染变量值还原为 ${REMOTE_HOME}/${CONTAINER_PROXY} 等，
 * 保证拉回快照绝不携带密钥明文。替换按「值更长优先」，避免短值
 * 是长值子串时破坏还原。
 */
function sanitizeForSnapshot(
  content: string,
  secrets: Record<string, string>,
  vars: Record<string, string>,
): string {
  let out = content;
  const secretPairs = Object.entries(secrets)
    .filter(([, v]) => typeof v === "string" && v.length > 0)
    .sort((a, b) => b[1].length - a[1].length);
  for (const [k, v] of secretPairs) {
    out = out.split(v).join(`\${secret:${k}}`);
  }
  const varPairs = Object.entries(vars)
    .filter(([, v]) => typeof v === "string" && v.length > 0)
    .sort((a, b) => b[1].length - a[1].length);
  for (const [k, v] of varPairs) {
    out = out.split(v).join(`\${${k}}`);
  }
  return out;
}

async function showDiffView(
  filePath: string,
  remote: string,
  desired: string,
): Promise<void> {  const tag = sha256(filePath).slice(0, 12);
  const remoteKey = `remote-${tag}`;
  const desiredKey = `desired-${tag}`;
  diffContents.set(remoteKey, remote);
  diffContents.set(desiredKey, desired);
  // 虚拟文档内容常驻内存：超过上限时淘汰最旧条目（打开中的旧 Diff 标签页
  // 会显示为空，重新触发冲突对比即可恢复），避免长期会话无界累积
  while (diffContents.size > 64) {
    const oldest = diffContents.keys().next().value;
    if (oldest === undefined) break;
    diffContents.delete(oldest);
  }
  await vscode.commands.executeCommand(
    "vscode.diff",
    vscode.Uri.parse(`${DIFF_SCHEME}:/${remoteKey}`),
    vscode.Uri.parse(`${DIFF_SCHEME}:/${desiredKey}`),
    `${filePath}（远端 ↔ 真源编译产物）`,
  );
}

export class SyncController {
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly status: vscode.StatusBarItem,
    private readonly secrets: SecretManager,
  ) {}

  async syncCurrentContainer(): Promise<SyncOutcome | undefined> {
    try {
      return await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: "AgentHub: 同步当前容器" },
        () => this.runSync(),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      vscode.window.showErrorMessage(`AgentHub 同步失败：${message}`);
      throw err;
    }
  }

  /** 状态栏漂移提醒（不写入）：连上容器后自动静默调用一次 */
  async checkDrift(silent: boolean): Promise<void> {
    let source: SourceBundle;
    try {
      source = await readSource(this.sourceRoot());
    } catch (err) {
      if (!silent) throw err;
      this.setStatus("$(eye-closed) AgentHub", String((err as Error).message));
      return;
    }
    try {
      const inspect = await this.rpc<InspectInfo>(INSPECT_CMD, {
        targetPaths: INSPECT_TARGET_PATHS,
      });
      let secrets: Record<string, string> = {};
      try {
        secrets = await this.secrets.getRequired(findSecretKeys(source.template));
      } catch (err) {
        if (!silent) throw err;
        this.setStatus("$(lock) AgentHub", `密钥未配置：${(err as Error).message}`);
        return;
      }
      const baselines =
        this.context.globalState.get<Record<string, Record<string, string>>>(STATE_KEY) ?? {};
      const plan = buildSyncPlan({ inspect, source, secrets, baselines });
      const drift = plan.writes.length + plan.deletes.length + plan.conflicts.length;
      if (drift === 0) {
        this.setStatus("$(check-all) AgentHub", `已同步 @ ${inspect.homeDir}`);
      } else {
        this.setStatus(
          `$(alert) AgentHub: 漂移 ${drift}`,
          `容器 ${inspect.homeDir} 与真源存在漂移：写入 ${plan.writes.length}、删除 ${plan.deletes.length}、冲突 ${plan.conflicts.length}（点击同步）`,
        );
        if (!silent) {
          vscode.window.showInformationMessage(
            `AgentHub：检测到 ${drift} 处漂移（冲突 ${plan.conflicts.length} 处），执行同步以处理`,
          );
        }
        const autoSync = vscode.workspace
          .getConfiguration("agenthub")
          .get<boolean>("autoSync", false);
        if (autoSync && plan.conflicts.length === 0) {
          await this.syncCurrentContainer();
        }
      }
    } catch (err) {
      if (!silent) throw err;
      this.setStatus("$(circle-slash) AgentHub", `漂移检测失败：${(err as Error).message}`);
    }
  }

  /** 面板用：环境预检（$HOME / 平台 / 代理 / 缺失命令 / 受管文件数）；失败返回错误信息 */
  async inspectRemote(): Promise<{
    inspect?: InspectInfo & { missingBins?: string[]; fileHashes?: Record<string, string> };
    error?: string;
  }> {
    try {
      const inspect = await this.rpc<
        InspectInfo & { missingBins?: string[]; fileHashes?: Record<string, string> }
      >(INSPECT_CMD, { targetPaths: INSPECT_TARGET_PATHS });
      return { inspect };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }

  private setStatus(text: string, tooltip: string): void {
    this.status.text = text;
    this.status.tooltip = tooltip;
  }

  private sourceRoot(): string {
    const configured = vscode.workspace
      .getConfiguration("agenthub")
      .get<string>("sourceRoot");
    return resolveSourceRoot(configured);
  }

  private async rpc<T>(command: string, args: unknown): Promise<T> {
    try {
      return (await vscode.commands.executeCommand(command, args)) as T;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(
        `跨端 RPC 失败（${command}）：${message}。请确认已连接远程容器 / Dev Container，且 AgentHub 双端扩展均已启用`,
      );
    }
  }

  private async runSync(): Promise<SyncOutcome> {
    // 1. 读取本机真源
    const source = await readSource(this.sourceRoot());

    // 2. 穿透 RPC 拿容器环境 + 目标路径哈希清单
    const inspect = await this.rpc<InspectInfo>(INSPECT_CMD, {
      targetPaths: INSPECT_TARGET_PATHS,
      checkBins: stdioCommands(source.template),
    });

    // 3. 渲染密钥（仅内存中，零落盘）
    const secrets = await this.secrets.getRequired(findSecretKeys(source.template));

    // 4. 编译 + Diff 生成同步计划
    const baselines =
      this.context.globalState.get<Record<string, Record<string, string>>>(STATE_KEY) ?? {};
    const plan = buildSyncPlan({ inspect, source, secrets, baselines });

    // 5. 漂移冲突：三选一（覆盖远端 / 拉回本机真源 / 打开 Diff 视图）
    let forced: ConflictWrite[] = [];
    let pulls: ConflictPull[] = [];
    let skipped: string[] = [];
    if (plan.conflicts.length > 0) {
      const resolution = await this.resolveConflicts(plan.conflicts, inspect, source);
      forced = resolution.forced;
      pulls = resolution.pulls;
      skipped = resolution.skipped;
    }

    // 6. 推送增量（覆盖远端的强制写入不带 expectedPrevHash）
    const writes = [...plan.writes, ...forced];
    let applied: string[] = [];
    let applyConflicts: string[] = [];
    if (writes.length > 0 || plan.deletes.length > 0) {
      const result = await this.rpc<{
        applied: string[];
        conflicts: string[];
        backupDir: string;
      }>(APPLY_CMD, { writes, deletes: plan.deletes });
      applied = result.applied;
      applyConflicts = result.conflicts;
      if (result.conflicts.length > 0) {
        vscode.window.showWarningMessage(
          `AgentHub：${result.conflicts.length} 个文件在写入时发生并发冲突，已跳过：${result.conflicts.join(", ")}`,
        );
      }
    }

    // 7. 反向回写：拉回本机真源（skills 文件）
    for (const p of pulls) {
      await fs.promises.mkdir(path.dirname(p.localPath), { recursive: true });
      await fs.promises.writeFile(p.localPath, p.content, "utf8");
    }

    // 8. 基线维护：仅真实落盘 / 拉回的文件计入
    const finalBaselines: Record<string, Record<string, string>> = { ...baselines };
    const perIdentity: Record<string, string> = { ...plan.newBaselines[plan.identity] };
    const appliedSet = new Set(applied);
    for (const w of writes) {
      if (!appliedSet.has(w.path)) delete perIdentity[w.path];
    }
    for (const p of pulls) perIdentity[p.remotePath] = p.remoteHash;
    for (const s of skipped) delete perIdentity[s];
    finalBaselines[plan.identity] = perIdentity;
    await this.context.globalState.update(STATE_KEY, finalBaselines);

    // 9. stdio MCP 依赖预检告警
    if (inspect.missingBins && inspect.missingBins.length > 0) {
      vscode.window.showWarningMessage(
        `AgentHub：容器内缺少 ${inspect.missingBins.join(", ")}，相关 stdio MCP 服务器将无法启动，建议改走宿主机 HTTP/SSE 网关`,
      );
    }

    // 10. 结果提示与状态栏（写入与删除分开统计，避免误导）
    const deleteSet = new Set(plan.deletes);
    const writtenCount = applied.filter((p) => !deleteSet.has(p)).length;
    const deletedCount = applied.length - writtenCount;
      const skippedCount = skipped.length + applyConflicts.length;
        if (writes.length === 0 && plan.deletes.length === 0 && pulls.length === 0) {
      vscode.window.showInformationMessage(
    `AgentHub：容器 ${inspect.homeDir} 已与真源一致（${plan.unchanged.length} 个文件）`,
      );
      } else {
      const parts = [`写入 ${writtenCount} 个文件`];
      if (deletedCount > 0) parts.push(`删除 ${deletedCount} 个文件`);
        if (pulls.length > 0) parts.push(`拉回 ${pulls.length} 个文件`);
      if (skippedCount > 0) parts.push(`跳过 ${skippedCount} 个漂移文件`);
    vscode.window.showInformationMessage(
    `AgentHub：${parts.join("，")} → 容器 ${inspect.homeDir}`,
      );
      }
    this.setStatus(
skippedCount > 0 ? `$(alert) AgentHub: ${skippedCount} 处漂移` : "$(check-all) AgentHub",
    `AgentHub Sync @ ${inspect.homeDir}`,
      );

      return {
      applied: writtenCount,
    deleted: deletedCount,
      unchanged: plan.unchanged.length,
      conflicts: plan.conflicts.length,
      homeDir: inspect.homeDir,
    };
  }

  /**
   * 反向同步：容器 → 本机真源。
   * - skills：容器较新拉回 / 容器新增拉回 / 双边都改三选一（覆盖本地 / 保留本地 / Diff）；
   * - 容器已删除的基线文件只报告，绝不自动删本地；
   * - MCP 配置（编译产物）：拉回为「脱敏快照」到 <真源>/container-snapshot/，
   *   密钥值还原为 ${secret:KEY}、变量还原为 ${REMOTE_HOME} 等，绝不落盘明文；
   * - 拉回的文件更新基线，使下一次正向同步判「本地 == 远端 == 基线」零漂移。
   */
  async pullContainerToSource(): Promise<PullOutcome | undefined> {
    try {
      return await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: "AgentHub: 容器 → 本机真源" },
        () => this.runPull(),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      vscode.window.showErrorMessage(`AgentHub 反向同步失败：${message}`);
      throw err;
    }
  }

  private async runPull(): Promise<PullOutcome> {
    // 1. 真源 + 容器现状
    const source = await readSource(this.sourceRoot());
    const inspect = await this.rpc<InspectInfo>(INSPECT_CMD, {
      targetPaths: INSPECT_TARGET_PATHS,
    });
    const baselines =
      this.context.globalState.get<Record<string, Record<string, string>>>(STATE_KEY) ?? {};
    const plan = buildPullPlan({ inspect, source, baselines });

    // 2. 双边都改过的文件：三选一
    const overrides: {
      remotePath: string;
      localPath: string;
      remoteHash: string;
      content: string;
    }[] = [];
    const keptLocal: string[] = [];
    for (const c of plan.conflicts) {
      const picked = await vscode.window.showInformationMessage(
        `容器与本机真源都改过：${c.remotePath}`,
        {
          modal: true,
          detail:
            "选择处理方式。「覆盖本地真源」把容器内容写回本机 skills 源文件；「保留本地」跳过（下次正向同步会以本地为准推进）。",
        },
        { title: "覆盖本地真源" },
        { title: "保留本地" },
        { title: "打开 Diff 视图" },
      );
      if (picked?.title === "覆盖本地真源") {
        const pulled = await this.rpc<{ content: string; sha256: string }>(PULL_FILE_CMD, {
          path: c.remotePath,
        });
        overrides.push({
          remotePath: c.remotePath,
          localPath: c.localPath,
          remoteHash: pulled.sha256 ?? c.remoteHash,
          content: pulled.content,
        });
      } else if (picked?.title === "打开 Diff 视图") {
        const pulled = await this.rpc<{ content: string }>(PULL_FILE_CMD, { path: c.remotePath });
        let localContent = "";
        try {
          localContent = await fs.promises.readFile(c.localPath, "utf8");
        } catch {
          localContent = "（本地文件读取失败）";
        }
        await showDiffView(c.remotePath, pulled.content, localContent);
        keptLocal.push(c.remotePath);
      } else {
        keptLocal.push(c.remotePath);
      }
    }

    // 3. 拉回写入本机真源（容器较新 + 容器新增 + 冲突覆盖项）
    let pulledCount = 0;
    const toPull: {
      remotePath: string;
      localPath: string;
      remoteHash: string;
      content?: string;
    }[] = [...plan.pulls, ...plan.newFiles, ...overrides];
    for (const item of toPull) {
      const content =
        item.content ??
        (await this.rpc<{ content: string }>(PULL_FILE_CMD, { path: item.remotePath })).content;
      await fs.promises.mkdir(path.dirname(item.localPath), { recursive: true });
      await fs.promises.writeFile(item.localPath, content, "utf8");
      pulledCount++;
    }

    // 4. MCP 配置脱敏快照（密钥未配置时跳过，绝不落盘明文）
    let snapshotCount = 0;
    if (plan.snapshots.length > 0) {
      const secretKeys = findSecretKeys(source.template);
      const secrets = secretKeys.length > 0
        ? await this.secrets.getRequired(secretKeys)
        : {};
      const profileEnv = pickProfile(source.profiles, inspect)?.env ?? {};
      const vars: Record<string, string> = {
        REMOTE_HOME: normalizeHome(inspect.homeDir),
        ...(inspect.envProxy ? { CONTAINER_PROXY: inspect.envProxy } : {}),
        ...profileEnv,
      };
      const tag = sha256(plan.identity).slice(0, 8);
      const snapDir = path.join(source.root, "container-snapshot", tag);
      for (const p of plan.snapshots) {
        const pulled = await this.rpc<{ content: string }>(PULL_FILE_CMD, { path: p });
        const safe = sanitizeForSnapshot(pulled.content, secrets, vars);
        // 兜底校验：替换后仍残留任何已知明文（变体/转义形态）则放弃该快照
        const residual = Object.entries(secrets).some(
          ([, v]) => v.length > 0 && safe.includes(v),
        );
        if (residual) continue;
        await fs.promises.mkdir(snapDir, { recursive: true });
        await fs.promises.writeFile(
          path.join(snapDir, path.posix.basename(p)),
          safe,
          "utf8",
        );
        snapshotCount++;
      }
    }

    // 5. 基线更新：拉回 / 新增 / 覆盖项以容器哈希为准；保留本地的基线不动
    if (toPull.length > 0) {
      const perIdentity: Record<string, string> = { ...baselines[plan.identity] };
      for (const [p, h] of Object.entries(plan.newBaselinePatch)) perIdentity[p] = h;
      for (const o of overrides) perIdentity[o.remotePath] = o.remoteHash;
      const finalBaselines: Record<string, Record<string, string>> = {
        ...baselines,
        [plan.identity]: perIdentity,
      };
      await this.context.globalState.update(STATE_KEY, finalBaselines);
    }

    // 6. 结果通知（含容器删除报告）
    const parts = [`拉回 ${pulledCount} 个文件（新增 ${plan.newFiles.length}）`];
    if (plan.conflicts.length > 0) {
      parts.push(`冲突 ${plan.conflicts.length}（覆盖本地 ${overrides.length}、保留本地 ${keptLocal.length}）`);
    }
    if (plan.remoteGone.length > 0) {
      parts.push(`容器已删除 ${plan.remoteGone.length} 个基线文件（本地未动）：${plan.remoteGone.join("、")}`);
    }
    parts.push(`脱敏快照 ${snapshotCount} 个 → 真源 container-snapshot/`);
    vscode.window.showInformationMessage(
      `AgentHub：${parts.join("，")}（容器 ${inspect.homeDir} → 本机真源）`,
    );
    this.setStatus("$(cloud-download) AgentHub", `AgentHub 反向同步 @ ${inspect.homeDir}`);
    setTimeout(() => this.setStatus("$(cloud-upload) AgentHub", "AgentHub Sync 双向同步"), 4000);

    return {
      pulled: pulledCount,
      newFiles: plan.newFiles.length,
      conflicts: plan.conflicts.length,
      overrides: overrides.length,
      keptLocal: keptLocal.length,
      remoteGone: plan.remoteGone.length,
      snapshots: snapshotCount,
      homeDir: inspect.homeDir,
    };
  }

  /**
   * 三选一冲突处理（README §5 防盲目覆盖）：
   * - 覆盖远端：以真源编译产物强制写入；
   * - 拉回本机真源：仅 skills 文件可反向回写到真源目录；
   * - 打开 IDE Diff 视图：远端内容 ↔ 真源编译产物对照，本轮跳过。
   */
  private async resolveConflicts(
    conflicts: { path: string; remoteHash: string; desiredContent: string }[],
    inspect: InspectInfo,
    source: SourceBundle,
  ): Promise<{
    forced: ConflictWrite[];
    pulls: ConflictPull[];
    skipped: string[];
  }> {
    const forced: ConflictWrite[] = [];
    const pulls: ConflictPull[] = [];
    const skipped: string[] = [];

    for (const c of conflicts) {
      const localPath = sourceFileForRemotePath(c.path, inspect.homeDir, source.root);
      const buttons: vscode.MessageItem[] = [
        { title: "覆盖远端" },
        ...(localPath ? [{ title: "拉回本机真源" }] : []),
        { title: "打开 Diff 视图" },
        { title: "跳过" },
      ];
      const picked = await vscode.window.showInformationMessage(
        `容器内文件已漂移（非上次同步基线）：${c.path}`,
        { modal: true, detail: "选择处理方式。覆盖前远端会自动保留 .bak 备份。" },
        ...buttons,
      );
      switch (picked?.title) {
        case "覆盖远端": {
          forced.push({ path: c.path, content: c.desiredContent });
          break;
        }
        case "拉回本机真源": {
          const pulled = await this.rpc<{ content: string; sha256: string }>(PULL_FILE_CMD, {
            path: c.path,
          });
          pulls.push({
            remotePath: c.path,
            localPath: localPath!,
            content: pulled.content,
            remoteHash: pulled.sha256,
          });
          break;
        }
        case "打开 Diff 视图": {
          const pulled = await this.rpc<{ content: string; sha256: string }>(PULL_FILE_CMD, {
            path: c.path,
          });
          await showDiffView(c.path, pulled.content, c.desiredContent);
          skipped.push(c.path);
          break;
        }
        default:
          skipped.push(c.path);
      }
    }
    return { forced, pulls, skipped };
  }
}
