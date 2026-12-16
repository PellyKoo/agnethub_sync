# AgentHub Sync — UI 扩展（`ui-ext`）

运行在本机（`extensionKind: ["ui"]`）的 AgentHub Sync 调度端：

- 读取本机唯一真源 `~/AgentHub/`（`skills/`、`mcp.template.json`、可选 `profiles.json`，可用 `agenthub.sourceRoot` 指向 Git 仓库 / 网盘镜像目录）；
- 从本机 `SecretStorage` 渲染 `${secret:KEY}` 密钥（零落盘）；
- 通过 IDE 内置跨宿主命令通道调用 Workspace 端 `agenthub.remote.inspect / apply / pullFile`；
- 漂移检测、冲突三选一（覆盖远端 / 拉回本机真源 / 打开 Diff 视图）与反向回写。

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
3. 连接远程 SSH / Dev Container 容器后，执行 `AgentHub: Sync Current Container`。

详细开发文档见仓库根目录 `README.md`。
