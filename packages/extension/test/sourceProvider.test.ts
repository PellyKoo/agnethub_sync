import { join } from "path";
import { describe, expect, it } from "vitest";
import {
  defaultSourceRoot,
  findSecretKeys,
  readSource,
  resolveSourceRoot,
  stdioCommands,
} from "../src/ui/sourceProvider";

const FIXTURE = join(__dirname, "fixtures", "agenthub-source");

describe("readSource", () => {
  it("读取真源：skills 递归 + 模板解析 + profiles", async () => {
    const source = await readSource(FIXTURE);
    expect(source.skills.map((s) => s.relPath)).toEqual([
      "low-friction-tech-collab/SKILL.md",
    ]);
    expect(source.template.servers["internal-docs"].transport).toBe("http");
    expect(source.profiles?.profiles.default).toBeDefined();
  });

  it("真源目录不存在 → 报错并给出指引", async () => {
    await expect(readSource(join(FIXTURE, "not-exist"))).rejects.toThrow(/真源目录不存在/);
  });

  it("mcp.template.json 带 UTF-8 BOM 也能正常解析（Windows 编辑痕迹）", async () => {
    const source = await readSource(join(__dirname, "fixtures", "agenthub-source-bom"));
    expect(source.template.servers["internal-docs"].transport).toBe("http");
  });

  it("profiles.json 损坏时报错，绝不静默丢掉环境变量配置", async () => {
    await expect(
      readSource(join(__dirname, "fixtures", "agenthub-source-bad-profile")),
    ).rejects.toThrow(/profiles\.json/);
  });
});

describe("findSecretKeys / stdioCommands", () => {
  it("扫描模板中的密钥占位符与 stdio 命令", async () => {
    const { template } = await readSource(FIXTURE);
    expect(findSecretKeys(template)).toEqual(["DOCS_API_KEY"]);
    expect(stdioCommands(template)).toEqual(["uvx"]);
  });
});

describe("resolveSourceRoot", () => {
  it("配置为空回退 ~/AgentHub；配置了就用配置值", () => {
    expect(resolveSourceRoot(undefined)).toBe(defaultSourceRoot());
    expect(resolveSourceRoot("D:/mirror/AgentHub")).toBe("D:/mirror/AgentHub");
    expect(resolveSourceRoot("   ")).toBe(defaultSourceRoot());
  });
});
