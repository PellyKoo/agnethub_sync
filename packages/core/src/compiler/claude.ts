import { posixJoin, serializeJson, stripBom } from "../util";
import { renderDeep } from "../template";
import type { CompiledFile, McpTemplate, RenderContext, SkillsSourceFile } from "../types";
import { serversFor } from "./shared";

export function claudeSkillsRoot(homeDir: string): string {
  return posixJoin(homeDir, ".claude/skills");
}

export function claudeMcpConfigPath(homeDir: string): string {
  // 采用 README 允许的 ~/.claude/mcp.json：独立文件、归插件所有，
  // 避免首次同步就撞上用户既有 ~/.claude.json 的冲突保护。
  return posixJoin(homeDir, ".claude/mcp.json");
}

/**
 * Claude Code 方言：
 * - transport: "http" → `type: "http"` + `url`；
 * - 保留 `allowed-tools` 扩展字段；
 * - 顶层键为 mcpServers 的 JSON。
 */
export function compileClaude(
  homeDir: string,
  template: McpTemplate,
  skills: SkillsSourceFile[],
  ctx: RenderContext,
): CompiledFile[] {
  const files: CompiledFile[] = skills.map((s) => ({
    path: posixJoin(claudeSkillsRoot(homeDir), s.relPath),
    content: stripBom(s.content),
  }));

  const servers = serversFor(template, "claude-code");
  const mcpServers: Record<string, Record<string, unknown>> = {};
  for (const [name, srv] of Object.entries(servers)) {
    const r = renderDeep(srv, ctx);
    const out: Record<string, unknown> = {};
    if (srv.transport === "http") {
      out.type = "http";
      out.url = r.url;
      if (r.headers && Object.keys(r.headers).length > 0) out.headers = r.headers;
    } else {
      out.command = r.command;
      if (r.args && r.args.length > 0) out.args = r.args;
      if (r.env && Object.keys(r.env).length > 0) out.env = r.env;
    }
    if (srv["allowed-tools"] !== undefined) {
      out["allowed-tools"] = renderDeep(srv["allowed-tools"] as unknown, ctx);
    }
    mcpServers[name] = out;
  }

  if (Object.keys(mcpServers).length > 0) {
    files.push({
      path: claudeMcpConfigPath(homeDir),
      content: serializeJson({ mcpServers }),
    });
  }
  return files;
}
