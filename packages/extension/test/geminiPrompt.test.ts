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

  it("技能内容含 ``` 代码块时口令围栏不被破坏", async () => {
    const source = await readSource(FIXTURE);
    const codey = "示例：\n```bash\necho hi\n```\n末行说明文字";
    source.skills[0] = { ...source.skills[0], content: codey };
    const text = buildGeminiPrompt(source);
    // 技能完整内容（含内部代码块）必须原样出现在口令中
    expect(text).toContain(codey);
    // 外层围栏必须比内容中任何反引号序列更长：
    // 围栏行 ````markdown 出现，且紧邻技能内容
    expect(text).toContain("````markdown\n" + codey + "\n````");
  });

  it("技能内容含 ```` 四反引号时围栏自动升级", async () => {
    const source = await readSource(FIXTURE);
    const codey = "嵌套示例：\n````text\n内层 ````\n````";
    source.skills[0] = { ...source.skills[0], content: codey };
    const text = buildGeminiPrompt(source);
    expect(text).toContain("`````markdown\n" + codey + "\n`````");
  });
});
