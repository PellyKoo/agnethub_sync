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
  if (isWorkspaceHost(context)) {
    activateRemoteRole(context);
  } else {
    activateUiRole(context);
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
