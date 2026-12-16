import { readFile } from "fs/promises";
import { join } from "path";
import { describe, expect, it } from "vitest";
import { buildSyncPlan } from "../src/planBuilder";
import { readSource } from "../src/sourceProvider";
import { sha256 } from "core";

const FIXTURE = join(__dirname, "fixtures", "agenthub-source");
const secrets = { DOCS_API_KEY: "sk-123" };

const inspect = {
  homeDir: "/home/dev",
  platform: "linux",
  envProxy: "http://proxy:7890",
  hostname: "dev-box",
  fileHashes: {},
};

async function plan(overrides: Partial<Parameters<typeof buildSyncPlan>[0]> = {}) {
  const source = await readSource(FIXTURE);
  return buildSyncPlan({
    inspect: JSON.parse(JSON.stringify(inspect)),
    source,
    secrets,
    baselines: {},
    ...overrides,
  });
}

describe("buildSyncPlan", () => {
  it("首次同步：三个目标全部进 writes，REMOTE_HOME/代理/网关变量已渲染", async () => {
    const p = await plan();
    // 3 个 skills 文件 + 3 个 MCP 配置
    expect(p.writes).toHaveLength(6);
    const claude = p.writes.find((w) => w.path === "/home/dev/.claude/mcp.json");
    const cfg = JSON.parse(claude!.content);
    expect(cfg.mcpServers["internal-docs"].url).toBe("http://172.17.0.1:8787/mcp/docs");
    expect(cfg.mcpServers["local-sqlite"].args).toContain("/home/dev/data/app.db");
    expect(cfg.mcpServers["local-sqlite"].env.HTTP_PROXY).toBe("http://proxy:7890");
    expect(p.identity).toBe("linux:/home/dev");
    expect(Object.keys(p.newBaselines[p.identity])).toHaveLength(6);
  });

  it("第二次同步：远端哈希即基线 → 全部 unchanged，无写入", async () => {
    const first = await plan();
    const p2 = await plan({
      inspect: { ...inspect, fileHashes: first.newBaselines[first.identity] },
      baselines: first.newBaselines,
    });
    expect(p2.writes).toHaveLength(0);
    expect(p2.deletes).toHaveLength(0);
    expect(p2.unchanged).toHaveLength(6);
    expect(p2.conflicts).toHaveLength(0);
  });

  it("容器内手工改动：远端偏离基线 → 冲突而非覆盖", async () => {
    const first = await plan();
    const remote = { ...first.newBaselines[first.identity] };
    const skillPath = "/home/dev/.claude/skills/low-friction-tech-collab/SKILL.md";
    remote[skillPath] = sha256("容器内被手工改过的内容");
    const p2 = await plan({
      inspect: { ...inspect, fileHashes: remote },
      baselines: first.newBaselines,
    });
    expect(p2.conflicts.map((c) => c.path)).toEqual([skillPath]);
    expect(p2.writes.map((w) => w.path)).not.toContain(skillPath);
  });

  it("真源删除 skill：基线中受管文件进入 toDelete", async () => {
    const first = await plan();
    // 用一个删除了 skill 的真源再次构建计划
    const source = await readSource(FIXTURE);
    source.skills = [];
    const p2 = await plan({
      source,
      inspect: { ...inspect, fileHashes: first.newBaselines[first.identity] },
      baselines: first.newBaselines,
    });
    expect(p2.deletes).toHaveLength(3);
    expect(p2.writes.every((w) => !w.path.includes("/skills/"))).toBe(true);
  });

  it("profiles 按 hostname 匹配并支持 targets 裁剪", async () => {
    const source = await readSource(FIXTURE);
    source.profiles = {
      profiles: { custom: { match: { hostname: "dev-box" }, targets: ["codex"] } },
    };
    const p = await plan({ source });
    expect(p.writes.map((w) => w.path)).toHaveLength(2); // codex skills + config.toml
    expect(p.writes.every((w) => w.path.startsWith("/home/dev/.codex"))).toBe(true);
  });

  it("写盘产物与 fixture 真源内容一致（哈希链路）", async () => {
    const p = await plan();
    const skillFile = p.writes.find(
      (w) => w.path === "/home/dev/.gemini/config/skills/low-friction-tech-collab/SKILL.md",
    )!;
    const local = await readFile(
      join(FIXTURE, "skills/low-friction-tech-collab/SKILL.md"),
      "utf8",
    );
    expect(skillFile.content).toBe(local);
  });
});
