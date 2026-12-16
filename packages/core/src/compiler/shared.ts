import type { McpTemplate, RenderContext, TargetId } from "../types";

/**
 * 按 targets 字段过滤出适用于某目标工具的 servers；缺省 targets 视为全端启用。
 * 过滤的同时做必填字段校验：transport:http 必须有 url、transport:stdio 必须有 command，
 * 否则静默产出残缺配置（如 httpUrl 缺失）会直接写坏容器内工具的 MCP 注册。
 */
export function serversFor(
  template: McpTemplate,
  target: TargetId,
): Record<string, McpTemplate["servers"][string]> {
  const out: Record<string, McpTemplate["servers"][string]> = {};
  for (const [name, srv] of Object.entries(template.servers ?? {})) {
    const targets = srv.targets as readonly string[] | undefined;
    if (!targets || targets.includes(target)) {
      if (srv.transport === "http" && typeof srv.url !== "string") {
        throw new Error(`MCP server「${name}」transport 为 http 但缺少 url 字段`);
      }
      if (srv.transport === "stdio" && typeof srv.command !== "string") {
        throw new Error(`MCP server「${name}」transport 为 stdio 但缺少 command 字段`);
      }
      out[name] = srv;
    }
  }
  return out;
}
