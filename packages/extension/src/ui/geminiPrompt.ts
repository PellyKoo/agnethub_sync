import type { SourceBundle } from "./sourceProvider";

/**
 * Gemini 网页端无官方 API（README 明确不做静默回写），
 * 仅生成一段「一键复制」的同步口令，供用户粘贴到网页端手动驱动同步。
 */
export function buildGeminiPrompt(source: SourceBundle): string {
  const skillBlocks = source.skills
    .map((s) => `### ${s.relPath}\n\n\`\`\`markdown\n${s.content}\n\`\`\``)
    .join("\n\n");

  const skillNames = source.skills.map((s) => s.relPath.split("/")[0]);
  const serverNames = Object.keys(source.template.servers ?? {});

  return [
    "请按以下 AgentHub 真源同步你的 Gemini 配置（内容以我提供为准，不要臆造字段值）：",
    "",
    `1. 将下列 Skills（共 ${source.skills.length} 个）写入 ~/.gemini/config/skills/：`,
    skillNames.length > 0 ? skillNames.join("、") : "（无）",
    "",
    "2. Skills 完整内容：",
    skillBlocks || "（无）",
    "",
    `3. MCP 服务器清单（来自 mcp.template.json，密钥由本机渲染，不在口令中）：${serverNames.join("、")}`,
    "请确认以上清单与配置后，逐项写入对应目录 / 配置文件。",
  ].join("\n");
}
