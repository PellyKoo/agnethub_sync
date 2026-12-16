# AgentHub Sync：跨工具、多容器 IDE 配置同步插件开发文档（MVP v0.1）

## 1. 目标与边界

* **核心定位：** 面向“本机 IDE + 远程 SSH / Docker 容器”工作流的开源扩展（兼容 Antigravity IDE、VS Code、Cursor）。在本机维护唯一真源，**连上哪个运行中的容器，就自动将 Skills 与按环境编译后的 MCP 配置注入到哪个容器**，无需重启容器或修改 Docker `-v` 挂载。
* **覆盖范围：**
  * **源端（本机）：** 支持本地目录、私有 Git 仓库、或 Google Drive 镜像目录作为唯一真源。
  * **目标端（容器内多厂商工具）：** Antigravity / Gemini CLI、Claude Code、Codex（可扩展插件化适配器）。
  * **同步内容：** 标准 `SKILL.md` 目录、按容器环境编译的 MCP 配置文件。
* **明确不做（MVP 边界）：**
  * 不做独立桌面 GUI 客户端（不与 `cc-switch` 正面竞争）。
  * 不做 Gemini 网页端静默回写（无官方 API，仅保留“一键复制同步指令”辅助）。
  * 不做容器内自动安装 `node` / `uvx` 运行时（仅做缺失预检并给出告警）。

---

## 2. 核心架构：UI 端 + Workspace 端双扩展协同

### 2.1 为什么不能只写单个扩展？

VS Code / Antigravity 的远程架构严格隔离了两个宿主进程：

* **UI 扩展（`extensionKind: ["ui"]`）：** 运行在本机电脑，能读本机真源目录与系统钥匙串，但**无法直接获取远程容器的 `$HOME` 路径或执行容器内依赖检查**。
* **Workspace 扩展（`extensionKind: ["workspace"]`）：** 运行在已连接的容器内部，能直接读写容器的 `~/.gemini/`、`~/.claude/` 并检查容器环境，但**读不到本机的真源目录**。

### 2.2 破局方案：单文件双角色扩展 + 内置跨端 RPC

整个插件收敛为 **1 个双角色扩展（`agenthub-sync.vsix`）**，同一份文件安装到两侧宿主后各承担一种角色：安装在本机的实例（`extensionKind: ["ui","workspace"]`，本机实例）读取真源、渲染密钥、负责调度；安装进容器的实例探测环境、执行写盘。跨宿主通信仍利用 IDE 原生支持跨宿主转发的 `vscode.commands.executeCommand` 通道，**完全绕开 Docker 权限、SSH 密钥二次配置和宿主机挂载限制**。

```text
[本机电脑 (UI Host)]                           [运行中的容器 (Workspace Host)]
  agenthub-sync 本机实例（UI 角色）              agenthub-sync 容器实例（Workspace 角色）
   ├── 读取本机真源 (Git / Drive 镜像目录)          ├── 探测 $HOME / 代理 / which uvx
   ├── 读取 SecretStorage 密钥                    ├── 计算容器内现有文件 SHA-256
   ├── 方言编译器 (packages/core)                 └── 原子写盘 (无 BOM UTF-8) + .bak 备份
   └─────────── vscode.commands.executeCommand (IDE 内置加密远程通道) ───────────┘
```

**单次同步数据流：**

1. 用户打开 IDE 并连上远程容器（Remote-SSH / Dev Container），两侧扩展同时激活。
2. **UI 端**调用内部命令 `agenthub.remote.inspect`，穿透 RPC 拿到容器的 `$HOME`、OS 类型、环境变量（如代理配置）及现有文件 SHA-256 哈希清单。
3. **UI 端**读取本机真源（`skills/` + `mcp.template.json`）和本机 `SecretStorage` 密钥，调用 **方言编译器（Core）** 为目标容器生成最终文件列表，并与远端哈希做 Diff。
4. 若检测到漂移（Drift），状态栏提示或按策略自动调用 `agenthub.remote.apply`，将增量文件包推送给 **Workspace 端**。
5. **Workspace 端**在容器内执行原子写入（临时文件 + rename，强制无 BOM UTF-8），并自动保留 `.bak` 备份。

---

## 3. 真源目录与跨厂商方言映射

### 3.1 本机真源目录规范（`~/AgentHub/`）

```text
AgentHub/
├── skills/                          # 跨厂商通用 Skill（标准 YAML 头 + Markdown）
│   └── low-friction-tech-collab/
│       └── SKILL.md
├── mcp.template.json                # 统一抽象的 MCP 声明（不含明文密钥）
└── profiles.json                    # 按容器名/主机名匹配的环境变量与启用清单
```

**`mcp.template.json` 统一抽象示例：**

```json
{
  "servers": {
    "internal-docs": {
      "transport": "http",
      "url": "${HOST_GATEWAY_URL}/mcp/docs",
      "headers": {
        "Authorization": "Bearer ${secret:DOCS_API_KEY}"
      },
      "targets": ["antigravity", "claude-code", "codex"]
    },
    "local-sqlite": {
      "transport": "stdio",
      "command": "uvx",
      "args": ["mcp-server-sqlite", "--db-path", "${REMOTE_HOME}/data/app.db"],
      "env": {
        "HTTP_PROXY": "${CONTAINER_PROXY}"
      },
      "targets": ["antigravity", "claude-code"]
    }
  }
}
```

### 3.2 跨厂商方言编译器映射表（`packages/core`）

| 目标工具 | 容器内 Skills 目录 | 容器内 MCP 配置文件路径 | 格式 | 关键方言转换规则 |
| :--- | :--- | :--- | :--- | :--- |
| **Antigravity / Gemini** | `~/.gemini/config/skills/` | `~/.gemini/antigravity/mcp_config.json` | JSON | `transport: "http"` 映射为 `httpUrl`；过滤非标准扩展字段 |
| **Claude Code** | `~/.claude/skills/` | `~/.claude.json`（或 `~/.claude/mcp.json`） | JSON | `transport: "http"` 映射为 `type: "http"` + `url`；保留 `allowed-tools` |
| **Codex** | `~/.codex/skills/` | `~/.codex/config.toml` | TOML | JSON 抽象树序列化为 `[mcp_servers.<name>]` TOML 块 |

---

## 4. 工程目录与模块接口

采用 TypeScript Monorepo（`pnpm workspace`），打包时产出**单个** `agenthub-sync.vsix`（双角色扩展：同一文件分别安装到本机与容器两侧宿主，或发布到 Open VSX / VS Marketplace 后在两侧各安装一次）：

```text
agenthub-sync/
├── packages/
│   ├── core/                  # 纯 TypeScript，零 VS Code 依赖（可直接复用做 CLI）
│   │   ├── compiler/          # 各厂商方言适配器（gemini.ts / claude.ts / codex.ts）
│   │   ├── template.ts        # 变量替换（${REMOTE_HOME}, ${secret:XXX}）
│   │   └── diff.ts            # SHA-256 清单比对与三向冲突检测
│   └── extension/             # 唯一扩展包：agenthub-sync（extensionKind: ["ui","workspace"]）
│       └── src/
│           ├── ui/            # 运行在本机实例：真源读取、密钥、状态栏与 RPC 调度
│           │   ├── sourceProvider.ts  # 读取本地/Git/Drive 镜像目录
│           │   ├── secretManager.ts  # 封装 vscode.SecretStorage
│           │   └── syncController.ts  # 状态栏、漂移检测、冲突三选一
│           └── remote/        # 运行在容器实例：探测与原子写盘
│               ├── envProbe.ts  # 探测 $HOME、代理变量、command 是否存在（which uvx/node）
│               └── fsApplier.ts # 原子写盘（无 BOM UTF-8）、备份与回滚
```

### 跨端 RPC 契约（内部命令）

| 命令 ID | 执行端 | 入参 | 返回值 |
| :--- | :--- | :--- | :--- |
| `agenthub.remote.inspect` | Workspace | `{ targetPaths: string[] }` | `{ homeDir, platform, envProxy, missingBins[], fileHashes: Record<path, sha256> }` |
| `agenthub.remote.apply` | Workspace | `{ writes: Array<{ path, content, expectedPrevHash? }>, deletes: string[] }` | `{ applied: string[], conflicts: string[], backupDir: string }` |
| `agenthub.remote.pullFile` | Workspace | `{ path: string }` | `{ content: string, sha256: string }`（用于容器内改完 Skill 后反向回写本机真源） |

---

## 5. 关键工程风险与防坑设计

* **防 BOM 与格式损坏：** Windows 本机编辑的文件偶发带 UTF-8 BOM 头，直接写进容器会导致部分 CLI 解析 JSON 报错；`fsApplier.ts` 写入前强制剥离 `\uFEFF` 并对 JSON/TOML 做一次反序列化校验。
* **防盲目覆盖（双向漂移保护）：** 写入前校验 `expectedPrevHash`。若在容器内临时调试修改了某个 `SKILL.md`，插件会中止覆盖并弹出三选一：**覆盖远端 / 拉回本机真源 / 打开 IDE Diff 视图**。
* **密钥零落盘：** 含 `${secret:KEY}` 的字段仅在 UI 端内存渲染后通过加密的 IDE 远程通道直传容器，绝不回写进本机 Git/网盘真源；容器侧仅写入目标工具必需的最终配置。
* **`stdio` MCP 依赖预检：** `envProbe.ts` 在注入前执行 `which <command>` 检查。若容器缺 `uvx` 或 `npx`，在状态栏高亮告警并建议改用宿主机 HTTP/SSE 网关，避免运行时静默失败。

---

## 6. 迭代路线与最小验收标准

### 6.1 阶段拆分

1. **Phase 1（核心编译器 + 单测）：** 完成 `packages/core`，用单元测试验证同一份 `mcp.template.json` 能无误编译出 Antigravity、Claude Code、Codex 三种合法配置。
2. **Phase 2（双端 RPC 最小闭环）：** 跑通 `ui-ext` ↔ `remote-ext` 通信，实现“连上容器后一键同步 `skills/` + 渲染写入 `mcp_config.json`”。
3. **Phase 3（漂移检测与反向回写）：** 增加状态栏漂移提醒、Diff 弹窗、反向拉回真源以及“复制 Gemini 网页端更新口令”按钮。

### 6.2 MVP 验收标准（可执行验证）

1. **编译打包：** `pnpm test` 全绿，`vsce package` 零报错产出 `.vsix` 并在 Antigravity IDE 安装加载成功。
2. **零重启注入：** 连接一个**已运行且无相关 `-v` 挂载**的 Docker 容器，执行 `AgentHub: Sync Current Container`，容器内 `~/.gemini/config/skills` 与 `~/.claude/skills` 下的文件 SHA-256 与本机真源一致。
3. **方言与编码校验：** 容器内生成的 `mcp_config.json` 经 `jq .` 校验合法、无 UTF-8 BOM（`head -c 3` 非 `efbbbf`），且 `${REMOTE_HOME}` 已替换为容器实际路径。
4. **冲突保护：** 手动修改容器内某 `SKILL.md` 后再次同步，插件触发冲突提示而非直接覆盖。