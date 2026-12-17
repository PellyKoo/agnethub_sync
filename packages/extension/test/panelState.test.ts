import { join } from "path";
import { describe, expect, it } from "vitest";
import { buildPanelState } from "../src/ui/panel/panelState";
import { readSource } from "../src/ui/sourceProvider";

const FIXTURE = join(__dirname, "fixtures", "agenthub-source");

describe("buildPanelState", () => {
  it("聚合真源 / 密钥状态 / 容器预检为可渲染的视图数据", async () => {
    const source = await readSource(FIXTURE);
    const state = buildPanelState({
      settings: { sourceRoot: "C:/truth", autoSync: true },
      source,
      secretStatus: { DOCS_API_KEY: true },
      inspect: {
        homeDir: "/home/dev",
        platform: "linux",
        hostname: "dev-box",
        envProxy: "http://proxy:7890",
        missingBins: ["uvx"],
        fileHashes: { "/home/dev/.codex/config.toml": "abc" },
      },
    });

    expect(state.settings).toEqual({ sourceRoot: "C:/truth", autoSync: true });
    expect(state.source.ok).toBe(true);
    if (state.source.ok) {
      expect(state.source.skills.map((s) => s.name)).toContain("low-friction-tech-collab");
      expect(state.source.servers.map((s) => s.name)).toContain("internal-docs");
      expect(state.source.profiles).toHaveLength(2); // default + dev-box
    }
    expect(state.secrets).toEqual([{ key: "DOCS_API_KEY", set: true }]);
    expect(state.remote.connected).toBe(true);
    if (state.remote.connected) {
      expect(state.remote.homeDir).toBe("/home/dev");
      expect(state.remote.missingBins).toEqual(["uvx"]);
      expect(state.remote.managedFiles).toBe(1);
    }
  });

  it("真源读取失败与容器未连接时给出可读错误，不抛出", () => {
    const state = buildPanelState({
      settings: { sourceRoot: "", autoSync: false },
      sourceError: "真源目录不存在：~/AgentHub",
      secretStatus: {},
    });
    expect(state.source.ok).toBe(false);
    if (!state.source.ok) expect(state.source.error).toContain("真源目录不存在");
    expect(state.secrets).toEqual([]);
    expect(state.remote.connected).toBe(false);
    if (!state.remote.connected) expect(state.remote.error).toBe("未连接容器");
  });

  it("密钥状态只带是否已设置标志，无明文字段", () => {
    const state = buildPanelState({
      settings: { sourceRoot: "", autoSync: false },
      secretStatus: { A: true, B: false },
    });
    expect(state.secrets).toEqual([
      { key: "A", set: true },
      { key: "B", set: false },
    ]);
    expect(JSON.stringify(state)).not.toMatch(/value|secret\b/i);
  });
});
