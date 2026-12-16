import { posixJoin, serializeJson, stripBom } from "../util";
import { renderDeep } from "../template";
import type { CompiledFile, McpTemplate, RenderContext, SkillsSourceFile } from "../types";
import { serversFor } from "./shared";

export function geminiSkillsRoot(homeDir: string): string {
  return posixJoin(homeDir, ".gemini/config/skills");
}

export function geminiMcpConfigPath(homeDir: string): string {
  return posixJoin(homeDir, ".gemini/antigravity/mcp_config.json");
}

/**
 * Antigravity / Gemini 方言：
 * - transport: "http" → `httpUrl`；
 * - 过滤非标准扩展字段（targets / transport / allowed-tools 不写入）；
 * - 顶层键为 mcpServers 的 JSON。
 */
export function compileGemini(
  homeDir: string,
  template: McpTemplate,
  skills: SkillsSourceFile[],
  ctx: RenderContext,
): CompiledFile[] {
  const files: CompiledFile[] = skills.map((s) => ({
    path: posixJoin(geminiSkillsRoot(homeDir), s.relPath),
    content: stripBom(s.content),
  }));

  const servers = serversFor(template, "antigravity");
  const mcpServers: Record<string, Record<string, unknown>> = {};
  for (const [name, srv] of Object.entries(servers)) {
    const r = renderDeep(srv, ctx);
    if (srv.transport === "http") {
      const out: Record<string, unknown> = { httpUrl: r.url };
      if (r.headers && Object.keys(r.headers).length > 0) out.headers = r.headers;
      mcpServers[name] = out;
    } else {
      const out: Record<string, unknown> = { command: r.command };
      if (r.args && r.args.length > 0) out.args = r.args;
      if (r.env && Object.keys(r.env).length > 0) out.env = r.env;
      mcpServers[name] = out;
    }
  }

  if (Object.keys(mcpServers).length > 0) {
    files.push({
      path: geminiMcpConfigPath(homeDir),
      content: serializeJson({ mcpServers }),
    });
  }
  return files;
}
