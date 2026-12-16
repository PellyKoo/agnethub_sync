import { readFileSync } from "fs";
import { resolve } from "path";
import { describe, expect, it } from "vitest";
import * as TOML from "smol-toml";
import { compileAllTargets, compileTarget } from "../src/compiler";
import { verifySerialized } from "../src/compiler/verify";
import type { McpTemplate } from "../src/types";

/** README §3.1 的统一抽象模板（同一份真源，编译出三种方言） */
const template: McpTemplate = JSON.parse(
  readFileSync(resolve(__dirname, "fixtures/mcp.template.json"), "utf8"),
);

const skills = [
  {
    relPath: "low-friction-tech-collab/SKILL.md",
    content: "---\nname: low-friction-tech-collab\n---\n用最低摩擦的方式协作。",
  },
];

const ctx = {
  vars: {
    REMOTE_HOME: "/root",
    CONTAINER_PROXY: "http://proxy:7890",
    HOST_GATEWAY_URL: "http://172.17.0.1:8787",
  },
  secrets: { DOCS_API_KEY: "sk-123" },
};

function byPath(files: { path: string; content: string }[], path: string) {
  const f = files.find((x) => x.path === path);
  if (!f) throw new Error(`未找到编译产物：${path}`);
  return f;
}

describe("三方言编译（Phase 1 验收）", () => {
  const all = compileAllTargets("/root", template, skills, ctx);

  it("Antigravity/Gemini：httpUrl 映射、过滤非标准字段、skills 目录正确", () => {
    const files = all.antigravity;
    const mcpPath = "/root/.gemini/antigravity/mcp_config.json";
    const cfg = JSON.parse(byPath(files, mcpPath).content);
    const docs = cfg.mcpServers["internal-docs"];
    expect(docs.httpUrl).toBe("http://172.17.0.1:8787/mcp/docs");
    expect(docs.headers.Authorization).toBe("Bearer sk-123");
    expect(docs.targets).toBeUndefined();
    expect(docs.transport).toBeUndefined();
    expect(docs["allowed-tools"]).toBeUndefined();

    const sqlite = cfg.mcpServers["local-sqlite"];
    expect(sqlite.command).toBe("uvx");
    expect(sqlite.args).toContain("/root/data/app.db");
    expect(sqlite.env.HTTP_PROXY).toBe("http://proxy:7890");

    const skill = byPath(files, "/root/.gemini/config/skills/low-friction-tech-collab/SKILL.md");
    expect(skill.content).toContain("low-friction-tech-collab");
  });

  it("Claude Code：type:\"http\" + url、保留 allowed-tools", () => {
    const files = all["claude-code"];
    const cfg = JSON.parse(byPath(files, "/root/.claude/mcp.json").content);
    const docs = cfg.mcpServers["internal-docs"];
    expect(docs.type).toBe("http");
    expect(docs.url).toBe("http://172.17.0.1:8787/mcp/docs");
    expect(docs.headers.Authorization).toBe("Bearer sk-123");
    expect(docs["allowed-tools"]).toEqual(["mcp__internal_docs__search"]);

    const skill = byPath(files, "/root/.claude/skills/low-friction-tech-collab/SKILL.md");
    expect(skill.content).toContain("low-friction-tech-collab");
  });

  it("Codex：[mcp_servers.<name>] TOML 块、targets 过滤生效", () => {
    const files = all.codex;
    const toml = byPath(files, "/root/.codex/config.toml").content;
    const parsed = TOML.parse(toml);
    const servers = parsed.mcp_servers as Record<string, Record<string, unknown>>;
    // local-sqlite 的 targets 不含 codex → 不应出现
    expect(servers["local-sqlite"]).toBeUndefined();
    expect(servers["internal-docs"].url).toBe("http://172.17.0.1:8787/mcp/docs");
    expect(toml).toContain("[mcp_servers.internal-docs]");

    const skill = byPath(files, "/root/.codex/skills/low-friction-tech-collab/SKILL.md");
    expect(skill.content).toContain("low-friction-tech-collab");
  });

  it("全部产物：JSON 可 jq、TOML 可解析、无 UTF-8 BOM、REMOTE_HOME 已替换", () => {
    for (const targetFiles of Object.values(all)) {
      for (const f of targetFiles) {
        expect(f.content.charCodeAt(0)).not.toBe(0xfeff);
        expect(f.content).not.toContain("${REMOTE_HOME}");
        expect(f.content).not.toContain("${secret:");
        verifySerialized(f.path, f.content); // .json → JSON.parse，.toml → TOML.parse
      }
    }
  });

  it("homeDir 归一化：尾部斜杠与反斜杠输入产出一致路径", () => {
    const noServerTemplate: McpTemplate = { servers: {} };
    const a = compileTarget("antigravity", "/root/", noServerTemplate, skills, {
      vars: {},
      secrets: {},
    });
    const b = compileTarget("antigravity", "\\root\\", noServerTemplate, skills, {
      vars: {},
      secrets: {},
    });
    expect(a.map((f) => f.path)).toEqual(b.map((f) => f.path));
  });

  it("真源 skills 带 BOM 时写入产物被剥离", () => {
    const out = compileTarget("claude-code", "/root", { servers: {} }, [
      { relPath: "bom/SKILL.md", content: "\uFEFF# 标题" },
    ], { vars: {}, secrets: {} });
    expect(out[0].content.charCodeAt(0)).not.toBe(0xfeff);
  });

  it("模板缺 url / command 时编译报错，而非静默产出残缺配置", () => {
    const httpNoUrl = {
      servers: { "bad-http": { transport: "http" } },
    } as unknown as McpTemplate;
    expect(() =>
      compileTarget("antigravity", "/root", httpNoUrl, [], {
        vars: {},
        secrets: {},
      }),
    ).toThrow(/url/i);

    const stdioNoCmd = {
      servers: { "bad-stdio": { transport: "stdio" } },
    } as unknown as McpTemplate;
    expect(() =>
      compileTarget("codex", "/root", stdioNoCmd, [], {
        vars: {},
        secrets: {},
      }),
    ).toThrow(/command/i);
  });
});
