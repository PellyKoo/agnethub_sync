import type { SourceBundle } from "./sourceProvider";

/**
 * Gemini 网页端无官方 API（README 明确不做静默回写），
 * 仅生成一段「一键复制」的同步口令，供用户粘贴到网页端手动驱动同步。
 */
export function buildGeminiPrompt(source: SourceBundle): string {
  const skillBlocks = source.skills
    .map((s) => {
      // 技能文档常自带 ``` 代码块：外层围栏必须比内容中
      // 已出现的最长反引号序列更长，否则提前闭合切坏 Markdown 结构
      const fence = fenceFor(s.content);
      return `### ${s.relPath}\n\n${fence}markdown\n${s.content}\n${fence}`;
    })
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

/** 取比内容中任何反引号序列都长的合法围栏（CommonMark 规则） */
function fenceFor(content: string): string {
  let longest = 2;
  for (const run of content.match(/`+/g) ?? []) {
    longest = Math.max(longest, run.length);
  }
  return "`".repeat(Math.max(3, longest + 1));
}
