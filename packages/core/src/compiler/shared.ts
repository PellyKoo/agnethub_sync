import type { McpTemplate, RenderContext, TargetId } from "../types";

/** 按 targets 字段过滤出适用于某目标工具的 servers；缺省 targets 视为全端启用 */
export function serversFor(
  template: McpTemplate,
  target: TargetId,
): Record<string, McpTemplate["servers"][string]> {
  const out: Record<string, McpTemplate["servers"][string]> = {};
  for (const [name, srv] of Object.entries(template.servers ?? {})) {
    const targets = srv.targets as readonly string[] | undefined;
    if (!targets || targets.includes(target)) {
      out[name] = srv;
    }
  }
  return out;
}
