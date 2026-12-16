/** 支持的目标端工具标识 */
export type TargetId = "antigravity" | "claude-code" | "codex";

export type Transport = "http" | "stdio";

/** mcp.template.json 中单个 MCP Server 的统一抽象（不含明文密钥） */
export interface McpServerTemplate {
  transport: Transport;
  /** transport: "http" 时必填 */
  url?: string;
  /** transport: "stdio" 时必填 */
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  /** transport: "http" 时可选 */
  headers?: Record<string, string>;
  /** 允许的扩展字段（如 claude 的 allowed-tools） */
  [key: string]: unknown;
}

/** mcp.template.json 根结构 */
export interface McpTemplate {
  servers: Record<string, McpServerTemplate>;
}

/** 变量替换上下文：环境变量 + 已在 UI 端解出的密钥（零落盘） */
export interface RenderContext {
  vars: Record<string, string>;
  secrets: Record<string, string>;
}

/** 编译产物：容器内绝对路径（POSIX 分隔符）+ 无 BOM UTF-8 文本 */
export interface CompiledFile {
  path: string;
  content: string;
}

/** 真源 skills/ 目录下的相对路径与内容 */
export interface SkillsSourceFile {
  relPath: string;
  content: string;
}
