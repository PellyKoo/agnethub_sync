# AgentHub Sync（Extension Pack）

面向「本机 IDE + 远程 SSH / Docker 容器」工作流的跨工具配置同步扩展包：

- **AgentHub Sync — UI**（运行在本机）：维护唯一真源、渲染密钥、调度同步；
- **AgentHub Sync — Remote**（运行在容器）：环境探测、原子写盘、备份与回滚。

在本机维护唯一真源（`~/AgentHub/`），连上哪个运行中的容器，就把标准 `SKILL.md` 技能目录与按环境编译后的 MCP 配置（Antigravity / Gemini、Claude Code、Codex 三方言）注入哪个容器，无需重启容器或修改 Docker `-v` 挂载。

详细开发文档见仓库根目录 `README.md`。
