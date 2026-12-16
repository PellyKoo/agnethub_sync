# AgentHub Sync — Remote 扩展（`remote-ext`）

运行在容器内（`extensionKind: ["workspace"]`）的 AgentHub Sync 执行端：

- `agenthub.remote.inspect`：探测 `$HOME`、平台、代理变量、`which` 依赖预检，并返回目标路径的 SHA-256 哈希清单（目录递归收集）；
- `agenthub.remote.apply`：原子写盘（临时文件 + rename）、强制无 BOM UTF-8、JSON/TOML 反序列化校验、覆盖 / 删除前自动保留 `.bak` 备份；
- `agenthub.remote.pullFile`：反向拉回容器内文件内容（供真源回写与 Diff 视图）。

本扩展不提供面向用户的命令，全部由 UI 扩展通过 IDE 跨宿主命令通道自动调用，请与 `AgentHub Sync — UI` 一起安装（或直接安装 `AgentHub Sync` 扩展包）。详细开发文档见仓库根目录 `README.md`。
