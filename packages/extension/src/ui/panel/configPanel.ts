import * as vscode from "vscode";
import type { SyncController } from "../syncController";
import type { SecretManager } from "../secretManager";
import { buildPanelState, type PanelState } from "./panelState";
import {
  defaultSourceRoot,
  findSecretKeys,
  initSourceRoot,
  readSource,
  resolveSourceRoot,
} from "../sourceProvider";

/**
 * 可视化配置面板（Webview）：
 * - 基本设置：真源目录（输入 / 浏览 / 打开目录）、自动同步开关；
 * - 真源概览：Skills、MCP servers、profiles 匹配规则；
 * - 密钥管理：扫描模板得到的密钥清单 + 状态徽章 + 面板内设置/清除
 *   （值只在内存中转 SecretStorage，绝不回传明文、不落盘）；
 * - 容器预检：$HOME / 平台 / 代理 / 缺失命令 / 受管文件数；
 * - 操作：立即同步、漂移检测。
 */
let currentPanel: vscode.WebviewPanel | undefined;

export function openConfigPanel(
  secrets: SecretManager,
  controller: SyncController,
): void {
  if (currentPanel) {
    currentPanel.reveal();
    return;
  }
  const panel = vscode.window.createWebviewPanel(
    "agenthubConfigPanel",
    "AgentHub 配置中心",
    vscode.ViewColumn.Active,
    { retainContextWhenHidden: true, enableScripts: true },
  );
  currentPanel = panel;
  panel.onDidDispose(() => {
    currentPanel = undefined;
  });

  const push = async () => {
    panel.webview.html = renderHtml(panel, await gatherState(secrets, controller));
  };

  panel.webview.onDidReceiveMessage(async (msg: { type: string; [k: string]: unknown }) => {
    const cfg = vscode.workspace.getConfiguration("agenthub");
    switch (msg.type) {
      case "refresh":
        break;
      case "setSourceRoot": {
        const value = typeof msg.value === "string" ? msg.value.trim() : "";
        await cfg.update("sourceRoot", value === "" ? undefined : value, true);
        break;
      }
      case "browseSourceRoot": {
        const picked = await vscode.window.showOpenDialog({
          canSelectFiles: false,
          canSelectFolders: true,
          canSelectMany: false,
          openLabel: "选择真源目录",
        });
        if (picked && picked.length > 0) {
          await cfg.update("sourceRoot", picked[0].fsPath, true);
        }
        break;
      }
      case "openSourceRoot": {
        const root = resolveSourceRoot(
          vscode.workspace.getConfiguration("agenthub").get<string>("sourceRoot") ?? "",
        );
        try {
          await vscode.env.openExternal(vscode.Uri.file(root));
        } catch {
          vscode.window.showWarningMessage(`AgentHub：无法打开目录 ${root}`);
        }
        break;
      }
      case "setAutoSync":
        await cfg.update("autoSync", msg.value === true, true);
        break;
      case "storeSecret": {
        const key = String(msg.key ?? "");
        const value = String(msg.value ?? "");
        if (!key || !value) {
          vscode.window.showWarningMessage("AgentHub：密钥名称与值都不能为空");
          break;
        }
        await secrets.store(key, value);
        vscode.window.showInformationMessage(`AgentHub：密钥 ${key} 已存入本机密钥库（不落盘）`);
        break;
      }
      case "clearSecret": {
        const key = String(msg.key ?? "");
        if (key) await secrets.delete(key);
        break;
      }
      case "initSource": {
        const root = await initSourceRoot(
          vscode.workspace.getConfiguration("agenthub").get<string>("sourceRoot") ?? "",
        );
        vscode.window.showInformationMessage(
          `AgentHub：真源骨架已初始化 ${root}（示例技能 skills/my-first-skill + 空 mcp.template.json，均不覆盖已有文件）`,
        );
        break;
      }
      case "syncNow": {
        try {
          await controller.syncCurrentContainer();
        } catch {
          /* 失败已在控制器内以通知形式提示 */
        }
        break;
      }
      case "pullToSource": {
        try {
          await controller.pullContainerToSource();
        } catch {
          /* 失败已在控制器内以通知形式提示 */
        }
        break;
      }
      case "checkDrift": {
        try {
          await controller.checkDrift(false);
        } catch (err) {
          vscode.window.showErrorMessage(
            `AgentHub 漂移检测失败：${err instanceof Error ? err.message : String(err)}`,
          );
        }
        break;
      }
      default:
        break;
    }
    await push();
  });

  void push();
}

async function gatherState(
  secrets: SecretManager,
  controller: SyncController,
): Promise<PanelState> {
  const cfg = vscode.workspace.getConfiguration("agenthub");
  const sourceRootRaw = cfg.get<string>("sourceRoot") ?? "";
  const autoSync = cfg.get<boolean>("autoSync", false);

  let source;
  let sourceError: string | undefined;
  try {
    source = await readSource(sourceRootRaw);
  } catch (err) {
    sourceError = err instanceof Error ? err.message : String(err);
  }

  const secretStatus: Record<string, boolean> = {};
  if (source) {
    for (const key of findSecretKeys(source.template)) {
      secretStatus[key] = await secrets.has(key);
    }
  }

  const { inspect, error } = await controller.inspectRemote();
  return buildPanelState({
    settings: { sourceRoot: sourceRootRaw || defaultSourceRoot(), autoSync },
    source,
    sourceError,
    secretStatus,
    inspect,
    inspectError: error,
  });
}

/** 渲染整页 HTML（每次状态更新整页重建，webview 侧无需自身状态管理） */
function renderHtml(panel: vscode.WebviewPanel, state: PanelState): string {
  const nonce = Math.random().toString(36).slice(2);
  const css = `
    body { padding: 0 20px 28px; font-family: var(--vscode-font-family); }
    h2 { font-size: 15px; margin: 22px 0 8px; color: var(--vscode-foreground); }
    .card { border: 1px solid var(--vscode-panel-border); border-radius: 6px; padding: 10px 14px; margin-bottom: 10px; }
    .row { display: flex; align-items: center; gap: 8px; margin: 6px 0; flex-wrap: wrap; }
    .k { color: var(--vscode-descriptionForeground); min-width: 110px; }
    input[type=text], input[type=password] {
      flex: 1; min-width: 220px; background: var(--vscode-input-background);
      color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, transparent);
      outline: none; padding: 4px 6px;
    }
    button {
      background: var(--vscode-button-background); color: var(--vscode-button-foreground);
      border: none; padding: 4px 12px; cursor: pointer; font-family: inherit;
    }
    button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
    button:disabled { opacity: .5; cursor: default; }
    .badge { font-size: 11px; border-radius: 4px; padding: 1px 8px; }
    .badge.ok { background: rgba(76,175,80,.18); color: #4caf50; }
    .badge.miss { background: rgba(229,57,53,.15); color: #e53935; }
    table { border-collapse: collapse; width: 100%; }
    th, td { text-align: left; padding: 4px 10px; border-bottom: 1px solid var(--vscode-panel-border); }
    th { color: var(--vscode-descriptionForeground); font-weight: normal; }
    .muted { color: var(--vscode-descriptionForeground); }
    .err { color: #e53935; }
  `;
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
<style>${css}</style>
</head>
<body>
<h2>AgentHub Sync 配置中心</h2>
<div class="card">
  <div class="row">
    <button class="primary" data-action="sync">本地 → 容器：立即同步</button>
    <button class="primary" data-action="pull">容器 → 本地：拉回真源</button>
    <button class="secondary" data-action="drift">检测漂移</button>
    <button class="secondary" data-action="refresh">刷新</button>
  </div>
</div>

<h2>基本设置</h2>
<div class="card">
  <div class="row">
    <span class="k">真源目录</span>
    <input id="sourceRoot" type="text" value="${escapeAttr(state.settings.sourceRoot)}" />
    <button data-action="saveRoot">保存</button>
    <button class="secondary" data-action="browseRoot">浏览…</button>
    <button class="secondary" data-action="openRoot">打开目录</button>
  </div>
  <div class="row">
    <span class="k">自动同步</span>
    <input id="autoSync" type="checkbox" ${state.settings.autoSync ? "checked" : ""} data-action="toggleAutoSync" />
    <span class="muted">漂移检测发现差异且无冲突时自动执行同步；存在冲突仍会弹三选一，绝不盲目覆盖</span>
  </div>
</div>

${renderSourceSection(state)}
${renderSecretsSection(state)}
${renderRemoteSection(state)}

<script nonce="${nonce}">
(function () {
  var vscode = acquireVsCodeApi();
  function send(m) { vscode.postMessage(m); }
  document.addEventListener("click", function (e) {
    var el = e.target;
    while (el && el !== document && !el.getAttribute("data-action")) { el = el.parentElement; }
    if (!el || !el.getAttribute) { return; }
    var action = el.getAttribute("data-action");
    if (action === "refresh" || action === "sync" || action === "drift" || action === "pull" || action === "initSource") {
      var typeMap = { refresh: "refresh", sync: "syncNow", drift: "checkDrift", pull: "pullToSource", initSource: "initSource" };
      send({ type: typeMap[action] });
      return;
    }
    if (action === "saveRoot") { send({ type: "setSourceRoot", value: document.getElementById("sourceRoot").value }); return; }
    if (action === "browseRoot") { send({ type: "browseSourceRoot" }); return; }
    if (action === "openRoot") { send({ type: "openSourceRoot" }); return; }
    if (action === "saveSecret") {
      var row = el.closest("tr");
      var key = row.getAttribute("data-key");
      var value = row.querySelector("input[type=password]").value;
      if (!value) { row.querySelector(".hint").textContent = "值不能为空"; return; }
      send({ type: "storeSecret", key: key, value: value });
      row.querySelector("input[type=password]").value = "";
      return;
    }
    if (action === "clearSecret") {
      send({ type: "clearSecret", key: el.closest("tr").getAttribute("data-key") });
      return;
    }
  });
  document.addEventListener("change", function (e) {
    if (e.target && e.target.id === "autoSync") { send({ type: "setAutoSync", value: e.target.checked }); }
  });
  document.getElementById("sourceRoot").addEventListener("keydown", function (e) {
    if (e.key === "Enter") { send({ type: "setSourceRoot", value: e.currentTarget.value }); }
  });
})();
</script>
</body>
</html>`;
}

function renderSourceSection(state: PanelState): string {
  if (!state.source.ok) {
    return `<h2>真源概览</h2>
<div class="card">
  <p class="err">真源读取失败：${escapeHtml(state.source.error)}</p>
  <p class="muted">真源是本机唯一权威目录（默认 <b>~/AgentHub</b>）：skills/ 放技能文档，mcp.template.json 声明 MCP 服务器（无服务器写 {"servers": {}} 即可）。skills 可以为空，模板文件必须存在。</p>
  <div class="row">
    <button data-action="initSource">一键初始化默认真源（不覆盖已有文件）</button>
    <button class="secondary" data-action="openRoot">打开目录</button>
  </div>
</div>`;
  }
  const s = state.source;
  const skills = s.skills
    .map((k) => `<tr><td>${escapeHtml(k.name)}</td><td class="muted">${escapeHtml(k.relPath)}</td><td>${k.bytes} B</td></tr>`)
    .join("");
  const servers = s.servers
    .map(
      (v) =>
        `<tr><td>${escapeHtml(v.name)}</td><td>${escapeHtml(v.transport)}</td><td class="muted">${escapeHtml(v.targets)}</td></tr>`,
    )
    .join("");
  const profiles = s.profiles
    .map(
      (p) =>
        `<tr><td>${escapeHtml(p.name)}</td><td class="muted">${escapeHtml(p.match)}</td><td>${escapeHtml(p.targets)}</td></tr>`,
    )
    .join("");
  return `<h2>真源概览（${escapeHtml(s.root)}）</h2>
<div class="card">
  <div class="row"><span class="k">Skills（${s.skills.length}）</span></div>
  <table><tr><th>名称</th><th>相对路径</th><th>大小</th></tr>${skills || '<tr><td colspan="3" class="muted">（无）</td></tr>'}</table>
  <div class="row"><span class="k">MCP 服务器（${s.servers.length}）</span></div>
  <table><tr><th>名称</th><th>传输</th><th>适用工具</th></tr>${servers || '<tr><td colspan="3" class="muted">（无）</td></tr>'}</table>
  <div class="row"><span class="k">profiles（${s.profiles.length}）</span></div>
  <table><tr><th>名称</th><th>匹配</th><th>启用工具</th></tr>${profiles || '<tr><td colspan="3" class="muted">（未配置，默认全端启用）</td></tr>'}</table>
</div>`;
}

function renderSecretsSection(state: PanelState): string {
  const rows = state.secrets
    .map((s) => {
      const badge = s.set
        ? '<span class="badge ok">已设置</span>'
        : '<span class="badge miss">未设置</span>';
      return `<tr data-key="${escapeAttr(s.key)}">
<td>${escapeHtml(s.key)}</td><td>${badge}</td>
<td class="row" style="margin:0">
  <input type="password" placeholder="${s.set ? "输入新值以更新" : "输入密钥值"}" />
  <button data-action="saveSecret" class="primary">保存</button>
  ${s.set ? '<button data-action="clearSecret" class="secondary">清除</button>' : ""}
  <span class="hint muted"></span>
</td></tr>`;
    })
    .join("");
  return `<h2>密钥管理（本机 SecretStorage，零落盘）</h2>
<div class="card">
${rows ? `<table><tr><th>密钥</th><th>状态</th><th>设置 / 更新</th></tr>${rows}</table>` : '<p class="muted">模板中未发现 ${secret:KEY} 引用，无需配置密钥。</p>'}
</div>`;
}

function renderRemoteSection(state: PanelState): string {
  if (!state.remote.connected) {
    return `<h2>容器预检</h2>
<div class="card"><p class="err">未连接：${escapeHtml(state.remote.error)}</p>
<p class="muted">连接远程 SSH / Dev Container 后，在容器侧也安装同一份 agenthub-sync.vsix，再执行「立即同步」。</p></div>`;
  }
  const r = state.remote;
  return `<h2>容器预检</h2>
<div class="card">
  <div class="row"><span class="k">$HOME</span><span>${escapeHtml(r.homeDir)}</span></div>
  <div class="row"><span class="k">平台 / 主机名</span><span>${escapeHtml(r.platform)} / ${escapeHtml(r.hostname)}</span></div>
  <div class="row"><span class="k">代理变量</span><span>${escapeHtml(r.envProxy)}</span></div>
  <div class="row"><span class="k">受管文件数</span><span>${r.managedFiles}</span></div>
  <div class="row"><span class="k">缺失命令</span><span>${
    r.missingBins.length > 0
      ? `<span class="err">${escapeHtml(r.missingBins.join("、"))}（相关 stdio MCP 将无法启动，建议改走 HTTP 网关）</span>`
      : '<span class="badge ok">无</span>'
  }</span></div>
</div>`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );
}

function escapeAttr(s: string): string {
  return escapeHtml(s);
}
