import { mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyFiles } from "../src/remote/fsApplier";
import { sha256 } from "core";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "agenthub-apply-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("applyFiles", () => {
  it("新文件：原子写入成功且强制无 BOM UTF-8", async () => {
    const target = join(root, ".claude", "mcp.json");
    const r = await applyFiles(
      [{ path: target, content: "\uFEFF{\"mcpServers\":{}}" }],
      [],
      join(root, "backups"),
    );
    expect(r.applied).toEqual([target]);
    const written = await readFile(target, "utf8");
    expect(written.charCodeAt(0)).not.toBe(0xfeff);
    expect(JSON.parse(written)).toEqual({ mcpServers: {} });
  });

  it("覆盖已有文件前自动保留 .bak 备份", async () => {
    const target = join(root, "skill.md");
    await writeFile(target, "old content", "utf8");
    const r = await applyFiles(
      [{ path: target, content: "new content" }],
      [],
      join(root, "backups"),
    );
    expect(r.applied).toEqual([target]);
    expect(await readFile(target, "utf8")).toBe("new content");
    // 备份文件里是旧内容
    const backup = (await import("fs")).readdirSync(r.backupDir)[0];
    const backupContent = await readFile(join(r.backupDir, backup), "utf8");
    expect(backupContent).toBe("old content");
    expect(backup).toContain(".bak");
  });

  it("expectedPrevHash 不匹配（容器内被手工改过）→ 冲突跳过，不覆盖", async () => {
    const target = join(root, "SKILL.md");
    await writeFile(target, "container-edited", "utf8");
    const r = await applyFiles(
      [{ path: target, content: "desired", expectedPrevHash: sha256("baseline") }],
      [],
      join(root, "backups"),
    );
    expect(r.conflicts).toEqual([target]);
    expect(r.applied).toEqual([]);
    expect(await readFile(target, "utf8")).toBe("container-edited");
  });

  it("expectedPrevHash 匹配基线 → 正常覆盖", async () => {
    const target = join(root, "SKILL.md");
    await writeFile(target, "baseline", "utf8");
    const r = await applyFiles(
      [{ path: target, content: "updated", expectedPrevHash: sha256("baseline") }],
      [],
      join(root, "backups"),
    );
    expect(r.applied).toEqual([target]);
    expect(await readFile(target, "utf8")).toBe("updated");
  });

  it("JSON 内容损坏 → 抛错中止，不写坏文件", async () => {
    const target = join(root, "cfg.json");
    await expect(
      applyFiles([{ path: target, content: "{broken" }], [], join(root, "backups")),
    ).rejects.toThrow();
    // 未写入半成品
    await expect(readFile(target, "utf8")).rejects.toThrow();
  });

  it("TOML 内容损坏 → 抛错中止", async () => {
    const target = join(root, "config.toml");
    await expect(
      applyFiles([{ path: target, content: "[broken" }], [], join(root, "backups")),
    ).rejects.toThrow();
  });

  it("删除：先备份再删除，目录递归创建", async () => {
    const target = join(root, "skills", "a", "SKILL.md");
    await applyFiles([{ path: target, content: "x" }], [], join(root, "backups"));
    const r = await applyFiles([], [target], join(root, "backups"));
    expect(r.applied).toEqual([target]);
    await expect(readFile(target, "utf8")).rejects.toThrow();
  });
});
