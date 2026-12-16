# AgentHub Sync（单文件双角色扩展）

面向「本机 IDE + 远程 SSH / Docker 容器」工作流的跨工具配置同步扩展，**一个 `.vsix` 同时承担两种角色**：

- **本机（UI Host）角色**：维护唯一真源 `~/AgentHub/`（`skills/` + `mcp.template.json` + 可选 `profiles.json`）、从本机 SecretStorage 渲染 `${secret:KEY}` 密钥（零落盘）、状态栏漂移提醒、冲突三选一（覆盖远端 / 拉回本机真源 / Diff 视图）与反向回写；
- **容器（Workspace Host）角色**：`$HOME` / 代理 / `which` 依赖预检、目标路径 SHA-256 清单、原子写盘（无 BOM、JSON/TOML 校验、`.bak` 备份）、反向拉取。

跨端通信走 IDE 内置的 `vscode.commands.executeCommand` 跨宿主加密通道，绕开 Docker 权限与 SSH 二次配置。

## 安装（同一个文件装两处）

1. 本地窗口：扩展视图 → `...` → **Install from VSIX...** → 选择 `agenthub-sync-0.1.0.vsix`（承担 UI 角色）；
2. 连接远程容器后：在该窗口再次 **Install from VSIX...** 安装同一文件（装入容器，承担执行端角色）。

## 命令

| 命令 | 说明 |
| --- | --- |
| `AgentHub: Sync Current Container` | 一键同步当前连接的容器 |
| `AgentHub: Check Drift` | 检查容器与真源的漂移（状态栏提醒） |
| `AgentHub: Set Secret` | 录入密钥到本机 SecretStorage |
| `AgentHub: Copy Gemini Web Sync Prompt` | 复制 Gemini 网页端同步口令 |

## 使用

1. 本机准备真源：`~/AgentHub/skills/<skill>/SKILL.md` 与 `mcp.template.json`；
2. 执行 `AgentHub: Set Secret` 配置模板中引用的密钥；
3. 连接远程 SSH / Dev Container 容器并完成双端安装后，执行 `AgentHub: Sync Current Container`。

详细开发文档见仓库根目录 `README.md`。
