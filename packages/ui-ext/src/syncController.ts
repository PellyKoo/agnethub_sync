import * as vscode from "vscode";
import { buildSyncPlan, type InspectInfo } from "./planBuilder";
import { findSecretKeys, readSource, resolveSourceRoot, stdioCommands } from "./sourceProvider";
import { SecretManager } from "./secretManager";

const STATE_KEY = "agenthub.baselines";
const INSPECT_CMD = "agenthub.remote.inspect";
const APPLY_CMD = "agenthub.remote.apply";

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
  unchanged: number;
  conflicts: number;
  homeDir: string;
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
    const root = this.sourceRoot();
    const source = await readSource(root);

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

    // 5. 漂移冲突：中止写入，绝不盲目覆盖（三选一交互属 Phase 3）
    if (plan.conflicts.length > 0) {
      const detail = plan.conflicts.map((c) => c.path).join("\n- ");
      vscode.window.showErrorMessage(
        `AgentHub：检测到容器内文件与真源漂移，已中止写入（覆盖远端 / 拉回本机的交互见后续版本）：\n- ${detail}`,
        { modal: true },
      );
      throw new Error(`漂移冲突 ${plan.conflicts.length} 处，已中止`);
    }

    // 6. 推送增量
    let appliedCount = 0;
    let applyConflicts = 0;
    if (plan.writes.length > 0 || plan.deletes.length > 0) {
      const result = await this.rpc<{
        applied: string[];
        conflicts: string[];
        backupDir: string;
      }>(APPLY_CMD, { writes: plan.writes, deletes: plan.deletes });
      appliedCount = result.applied.length;
      applyConflicts = result.conflicts.length;
      if (result.conflicts.length > 0) {
        vscode.window.showWarningMessage(
          `AgentHub：${result.conflicts.length} 个文件在写入时发生并发冲突，已跳过：${result.conflicts.join(", ")}`,
        );
      }
    }

    // 7. 更新基线（仅成功写入的文件计入新基线）
    const finalBaselines: Record<string, Record<string, string>> = { ...baselines };
    const perIdentity = { ...plan.newBaselines[plan.identity] };
    for (const c of plan.conflicts.map((c) => c.path)) {
      if (perIdentity[c] === undefined) {
        // 远端漂移文件保留旧基线之外（基线中本就没有 → 保持缺失）
        delete perIdentity[c];
      }
    }
    finalBaselines[plan.identity] = perIdentity;
    await this.context.globalState.update(STATE_KEY, finalBaselines);

    // 8. 缺依赖告警（stdio MCP 运行时预检）
    if (inspect.missingBins && inspect.missingBins.length > 0) {
      vscode.window.showWarningMessage(
        `AgentHub：容器内缺少 ${inspect.missingBins.join(", ")}，相关 stdio MCP 服务器将无法启动，建议改走宿主机 HTTP/SSE 网关`,
      );
    }

    const total = plan.writes.length + plan.unchanged.length;
    if (plan.writes.length === 0 && plan.deletes.length === 0) {
      vscode.window.showInformationMessage(
        `AgentHub：容器 ${inspect.homeDir} 已与真源一致（${plan.unchanged.length} 个文件）`,
      );
    } else {
      vscode.window.showInformationMessage(
        `AgentHub：已同步 ${appliedCount}/${total} 个文件到容器 ${inspect.homeDir}`,
      );
    }

    this.status.text = `$(cloud-upload) AgentHub ✓ ${appliedCount + plan.unchanged.length}`;
    this.status.tooltip = `AgentHub Sync @ ${inspect.homeDir}（未同步冲突 ${applyConflicts}）`;

    return {
      applied: appliedCount,
      unchanged: plan.unchanged.length,
      conflicts: plan.conflicts.length + applyConflicts,
      homeDir: inspect.homeDir,
    };
  }
}
