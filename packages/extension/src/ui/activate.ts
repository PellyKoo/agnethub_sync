import * as vscode from "vscode";
import { buildGeminiPrompt } from "./geminiPrompt";
import { openConfigPanel } from "./panel/configPanel";
import { SecretManager, promptAndStoreSecret } from "./secretManager";
import { readSource } from "./sourceProvider";
import { DiffContentProvider, SyncController } from "./syncController";

/** UI 端角色：运行在本机扩展宿主（状态栏、命令、漂移检测调度） */
export function activateUiRole(context: vscode.ExtensionContext): void {
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  status.command = "agenthub.openConfigPanel";
  status.text = "$(cloud-upload) AgentHub";
  status.tooltip = "AgentHub Sync：点击打开配置中心（真源 / 密钥 / 容器预检 / 一键同步）";
  status.show();

  const secrets = new SecretManager(context.secrets);
  const controller = new SyncController(context, status, secrets);

  context.subscriptions.push(
    status,
    vscode.workspace.registerTextDocumentContentProvider(
      "agenthub-diff",
      new DiffContentProvider(),
    ),
    vscode.commands.registerCommand("agenthub.openConfigPanel", () =>
      openConfigPanel(secrets, controller),
    ),
    vscode.commands.registerCommand("agenthub.syncCurrentContainer", () =>
      controller.syncCurrentContainer(),
    ),
    vscode.commands.registerCommand("agenthub.pullContainerToSource", () =>
      controller.pullContainerToSource(),
    ),
    vscode.commands.registerCommand("agenthub.setSecret", () =>
      promptAndStoreSecret(context.secrets),
    ),
    vscode.commands.registerCommand("agenthub.checkDrift", async () => {
      try {
        await controller.checkDrift(false);
      } catch (err) {
        vscode.window.showErrorMessage(
          `AgentHub 漂移检测失败：${(err as Error).message}`,
        );
      }
    }),
    vscode.commands.registerCommand("agenthub.copyGeminiPrompt", async () => {
      try {
        const source = await readSource(
          vscode.workspace.getConfiguration("agenthub").get<string>("sourceRoot") ||
            "",
        );
        await vscode.env.clipboard.writeText(buildGeminiPrompt(source));
        vscode.window.showInformationMessage(
          "AgentHub：Gemini 网页端同步口令已复制到剪贴板，粘贴到网页端即可手动驱动同步",
        );
      } catch (err) {
        vscode.window.showErrorMessage(`AgentHub：生成口令失败：${(err as Error).message}`);
      }
    }),
  );

  // 连上容器后自动做一次静默漂移检测（状态栏提醒，不写入）
  setTimeout(() => {
    void controller.checkDrift(true);
  }, 5000);
}
