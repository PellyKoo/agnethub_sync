import * as vscode from "vscode";
import { SecretManager, promptAndStoreSecret } from "./secretManager";
import { SyncController } from "./syncController";

export function activate(context: vscode.ExtensionContext): void {
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  status.command = "agenthub.syncCurrentContainer";
  status.text = "$(cloud-upload) AgentHub";
  status.tooltip = "AgentHub Sync：一键同步当前容器（Skills + MCP 配置）";
  status.show();

  const secrets = new SecretManager(context.secrets);
  const controller = new SyncController(context, status, secrets);

  context.subscriptions.push(
    status,
    vscode.commands.registerCommand("agenthub.syncCurrentContainer", () =>
      controller.syncCurrentContainer(),
    ),
    vscode.commands.registerCommand("agenthub.setSecret", () =>
      promptAndStoreSecret(context.secrets),
    ),
  );
}

export function deactivate(): void {
  /* noop */
}
