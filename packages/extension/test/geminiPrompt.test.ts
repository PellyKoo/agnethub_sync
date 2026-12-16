import { join } from "path";
import { describe, expect, it } from "vitest";
import { buildGeminiPrompt } from "../src/ui/geminiPrompt";
import { readSource } from "../src/ui/sourceProvider";

const FIXTURE = join(__dirname, "fixtures", "agenthub-source");

describe("buildGeminiPrompt", () => {
  it("口令包含技能名、SKILL 内容与 MCP 服务器清单，且不含密钥值", async () => {
    const source = await readSource(FIXTURE);
    const text = buildGeminiPrompt(source);
    expect(text).toContain("low-friction-tech-collab");
    expect(text).toContain("以最低摩擦的方式跨工具协作");
    expect(text).toContain("internal-docs");
    expect(text).toContain("local-sqlite");
    expect(text).not.toContain("sk-123"); // 密钥零落盘：口令不携带密钥
    expect(text).toContain("mcp.template.json");
  });
});
