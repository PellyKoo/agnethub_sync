import * as TOML from "smol-toml";
import { posixJoin, stripBom } from "../util";
import { renderDeep } from "../template";
import type { CompiledFile, McpTemplate, RenderContext, SkillsSourceFile } from "../types";
import { serversFor } from "./shared";

export function codexSkillsRoot(homeDir: string): string {
  return posixJoin(homeDir, ".codex/skills");
}

export function codexConfigPath(homeDir: string): string {
  return posixJoin(homeDir, ".codex/config.toml");
}

/**
 * Codex 方言：JSON 抽象树序列化为 `[mcp_servers.<name>]` TOML 块。
 * - stdio → `command` / `args` / `env`（env 为子表）；
 * - http → `url`（+ 可选 `headers` 子表）。
 */
export function compileCodex(
  homeDir: string,
  template: McpTemplate,
  skills: SkillsSourceFile[],
  ctx: RenderContext,
): CompiledFile[] {
  const files: CompiledFile[] = skills.map((s) => ({
    path: posixJoin(codexSkillsRoot(homeDir), s.relPath),
    content: stripBom(s.content),
  }));

  const servers = serversFor(template, "codex");
  const mcpServers: Record<string, Record<string, unknown>> = {};
  for (const [name, srv] of Object.entries(servers)) {
    const r = renderDeep(srv, ctx);
    const out: Record<string, unknown> = {};
    if (srv.transport === "http") {
      out.url = r.url;
      if (r.headers && Object.keys(r.headers).length > 0) out.headers = r.headers;
    } else {
      out.command = r.command;
      if (r.args && r.args.length > 0) out.args = r.args;
      if (r.env && Object.keys(r.env).length > 0) out.env = r.env;
    }
    mcpServers[name] = out;
  }

  if (Object.keys(mcpServers).length > 0) {
    files.push({
      path: codexConfigPath(homeDir),
      content: TOML.stringify({ mcp_servers: mcpServers }) + "\n",
    });
  }
  return files;
}
