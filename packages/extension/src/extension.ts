import * as vscode from "vscode";
import { activateRemoteRole } from "./remote/activate";
import { activateUiRole } from "./ui/activate";

/**
 * 单文件双角色入口（MVP v0.2 形态）：
 * 同一个 agenthub-sync.vsix 分别安装到本机与容器后，
 * 每个宿主上的实例按运行位置只承担一种角色——
 * - 本机（UI Host）：真源读取 / 密钥渲染 / 同步调度与状态栏；
 * - 容器（Workspace Host）：环境探测 / 原子写盘 / 反向拉取。
 * 跨端通信仍走 IDE 内置的 vscode.commands.executeCommand 加密远程通道。
 */
export function activate(context: vscode.ExtensionContext): void {
  const workspaceHost = isWorkspaceHost(context);
  // 输出到扩展宿主日志：Extensions 面板 → AgentHub Sync → 侧栏「运行日志」可查
  console.log(
    `[AgentHub] 激活于 ${workspaceHost ? "Workspace 宿主（容器执行端）" : "UI 宿主（本机调度端）"}：${context.extensionUri.fsPath}`,
  );
  try {
    if (workspaceHost) {
      activateRemoteRole(context);
    } else {
      activateUiRole(context);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // 激活失败绝不静默：用户能直接看到原因而不是「图标消失」
    void vscode.window.showErrorMessage(`AgentHub 激活失败：${message}`);
    console.error(`[AgentHub] 激活失败：${message}`);
  }
}

/** 判定当前实例运行在哪个扩展宿主 */
function isWorkspaceHost(context: vscode.ExtensionContext): boolean {
  // 1) 扩展安装路径：远程宿主统一位于 ~/.vscode-server 下
  const location = context.extensionUri.fsPath.toLowerCase();
  if (
    location.includes("vscode-server") ||
    location.includes(".vscode-remote") ||
    location.includes("vscode_cli")
  ) {
    return true;
  }
  // 2) 运行时 extensionKind（反映实际所在宿主）
  const ext = vscode.extensions.getExtension("agenthub.agenthub-sync");
  if (ext && ext.extensionKind === vscode.ExtensionKind.Workspace) {
    return true;
  }
  return false;
}

export function deactivate(): void {
  /* noop */
}
