import { readFile } from "fs/promises";
import { join } from "path";
import { describe, expect, it } from "vitest";
import { buildPullPlan, buildSyncPlan, sourceFileForRemotePath } from "../src/ui/planBuilder";
import { readSource } from "../src/ui/sourceProvider";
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

  it("profiles targets 全部非法 → 报错中止，绝不进入空 desired 的删除路径", async () => {
    const source = await readSource(FIXTURE);
    source.profiles = {
      profiles: { bad: { match: { hostname: "dev-box" }, targets: ["anti-gravity", "typo"] } },
    };
    await expect(plan({ source })).rejects.toThrow(/targets/);
  });

  it("profiles targets 重复项去重，不产生重复写入", async () => {
    const source = await readSource(FIXTURE);
    source.profiles = {
      profiles: {
        dup: { match: { hostname: "dev-box" }, targets: ["codex", "codex", "antigravity"] },
      },
    };
    const p = await plan({ source });
    expect(p.writes).toHaveLength(4); // codex 2 + antigravity 2
    expect(new Set(p.writes.map((w) => w.path)).size).toBe(4);
  });

  it("profile 按 homeDir 匹配时容忍尾部斜杠（归一化比较）", async () => {
    const source = await readSource(FIXTURE);
    source.profiles = {
      profiles: {
        box: {
          match: { homeDir: "/home/dev/" },
          env: { HOST_GATEWAY_URL: "http://172.17.0.1:8787" },
          targets: ["claude-code"],
        },
      },
    };
    const p = await plan({ source });
    expect(p.writes).toHaveLength(2); // claude skills + mcp.json
    const cfg = JSON.parse(
      p.writes.find((w) => w.path === "/home/dev/.claude/mcp.json")!.content,
    );
    expect(cfg.mcpServers["internal-docs"].url).toBe("http://172.17.0.1:8787/mcp/docs");
  });

  it("真源更新、远端仍在基线 → 正常推进覆盖（带 expectedPrevHash），而非冲突", async () => {
    const first = await plan();
    const source = await readSource(FIXTURE);
    source.skills[0] = { ...source.skills[0], content: "本地真源更新后的内容" };
    const p2 = await plan({
      source,
      inspect: { ...inspect, fileHashes: first.newBaselines[first.identity] },
      baselines: first.newBaselines,
    });
    const skillPaths = p2.writes
      .map((w) => w.path)
      .filter((p) => p.endsWith("low-friction-tech-collab/SKILL.md"));
    expect(skillPaths).toHaveLength(3);
    expect(p2.conflicts).toHaveLength(0);
    for (const w of p2.writes) {
      if (w.path.endsWith("low-friction-tech-collab/SKILL.md")) {
        expect(w.expectedPrevHash).toBe(first.newBaselines[first.identity][w.path]);
      }
    }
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

  it("冲突项携带真源编译产物内容（Diff 视图用）", async () => {
    const first = await plan();
    const remote = { ...first.newBaselines[first.identity] };
    const skillPath = "/home/dev/.codex/skills/low-friction-tech-collab/SKILL.md";
    remote[skillPath] = sha256("drift");
    const p2 = await plan({
      inspect: { ...inspect, fileHashes: remote },
      baselines: first.newBaselines,
    });
    const conflict = p2.conflicts.find((c) => c.path === skillPath)!;
    expect(conflict.desiredContent).toContain("low-friction-tech-collab");
    expect(conflict.remoteHash).toBe(sha256("drift"));
  });
});

describe("sourceFileForRemotePath（反向回写映射）", () => {
  const root = "D:/mirror/AgentHub";

  it("三个目标的 skills 文件都能映射回真源 skills/", () => {
    expect(
      sourceFileForRemotePath("/home/dev/.gemini/config/skills/a/SKILL.md", "/home/dev", root),
    ).toBe(join(root, "skills", "a", "SKILL.md"));
    expect(
      sourceFileForRemotePath("/home/dev/.claude/skills/a/SKILL.md", "/home/dev", root),
    ).toBe(join(root, "skills", "a", "SKILL.md"));
    expect(
      sourceFileForRemotePath("/home/dev/.codex/skills/a/SKILL.md", "/home/dev", root),
    ).toBe(join(root, "skills", "a", "SKILL.md"));
  });

  it("MCP 配置等编译产物不提供反向回写（undefined）", () => {
    expect(
      sourceFileForRemotePath("/home/dev/.claude/mcp.json", "/home/dev", root),
    ).toBeUndefined();
    expect(
      sourceFileForRemotePath("/home/dev/.gemini/antigravity/mcp_config.json", "/home/dev", root),
    ).toBeUndefined();
    expect(
      sourceFileForRemotePath("/etc/hosts", "/home/dev", root),
    ).toBeUndefined();
  });

  it("homeDir 带尾部斜杠 / 反斜杠也能命中", () => {
    expect(
      sourceFileForRemotePath("/home/dev/.codex/skills/a/SKILL.md", "\\home\\dev\\", root),
    ).toBe(join(root, "skills", "a", "SKILL.md"));
  });
});

describe("buildPullPlan（容器 → 本机真源）", () => {
const SKILL = "/home/dev/.claude/skills/low-friction-tech-collab/SKILL.md";

async function pullPlan(args: {
  remote: Record<string, string>;
  baselines?: Record<string, Record<string, string>>;
  source?: Awaited<ReturnType<typeof readSource>>;
}) {
  return buildPullPlan({
    inspect: { ...inspect, fileHashes: args.remote },
    source: args.source ?? (await readSource(FIXTURE)),
    baselines: args.baselines ?? {},
  });
}

it("容器改了 skills、本地真源仍等于基线 → 拉回覆盖本地", async () => {
  const first = await plan();
  const remote = { ...first.newBaselines[first.identity] };
  remote[SKILL] = sha256("容器内编辑后的内容");
  const p = await pullPlan({ remote, baselines: first.newBaselines });
  expect(p.pulls.map((x) => x.remotePath)).toContain(SKILL);
  expect(p.conflicts).toHaveLength(0);
  expect(p.newBaselinePatch[SKILL]).toBe(sha256("容器内编辑后的内容"));
});

it("容器与本地真源都改过 → 冲突三选一，不盲目覆盖", async () => {
  const first = await plan();
  const remote = { ...first.newBaselines[first.identity] };
  remote[SKILL] = sha256("容器新内容");
  const source = await readSource(FIXTURE);
  source.skills[0] = { ...source.skills[0], content: "本地新内容" };
  const p = await pullPlan({ remote, baselines: first.newBaselines, source });
  expect(p.conflicts.map((c) => c.remotePath)).toContain(SKILL);
  expect(p.pulls).toHaveLength(0);
});

it("容器新增 skills 文件（本地真源无对应）→ 拉回新增", async () => {
  const first = await plan();
  const remote = { ...first.newBaselines[first.identity] };
  remote["/home/dev/.codex/skills/brand-new/SKILL.md"] = sha256("容器新建技能");
  const p = await pullPlan({ remote, baselines: first.newBaselines });
  expect(p.newFiles.map((x) => x.remotePath)).toContain(
    "/home/dev/.codex/skills/brand-new/SKILL.md",
  );
  expect(p.pulls).toHaveLength(0);
  expect(p.conflicts).toHaveLength(0);
});

it("容器删除基线文件 → 只报告，绝不自动删本地真源", async () => {
  const first = await plan();
  const remote = { ...first.newBaselines[first.identity] };
  delete remote["/home/dev/.codex/skills/low-friction-tech-collab/SKILL.md"];
  const p = await pullPlan({ remote, baselines: first.newBaselines });
  expect(p.remoteGone).toContain("/home/dev/.codex/skills/low-friction-tech-collab/SKILL.md");
});

it("容器与本地一致 → 无拉取；MCP 配置列入脱敏快照而非覆盖模板", async () => {
  const first = await plan();
  const p = await pullPlan({
    remote: first.newBaselines[first.identity],
    baselines: first.newBaselines,
  });
  expect(p.pulls).toHaveLength(0);
  expect(p.newFiles).toHaveLength(0);
  expect(p.conflicts).toHaveLength(0);
  expect(p.snapshots).toEqual(
    expect.arrayContaining([
      "/home/dev/.gemini/antigravity/mcp_config.json",
      "/home/dev/.claude/mcp.json",
      "/home/dev/.codex/config.toml",
    ]),
  );
});
});
