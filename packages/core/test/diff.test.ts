import { describe, expect, it } from "vitest";
import { diffManifest, sha256 } from "../src/diff";

const A = "content-A";
const B = "content-B";
const C = "container-edited";
const hA = sha256(A);
const hB = sha256(B);
const hC = sha256(C);

describe("diffManifest", () => {
  it("远端哈希等于期望内容 → unchanged，不重写", () => {
    const r = diffManifest([{ path: "/root/.claude.json", content: A }], {
      "/root/.claude.json": hA,
    });
    expect(r.unchanged).toEqual(["/root/.claude.json"]);
    expect(r.toWrite).toHaveLength(0);
    expect(r.conflicts).toHaveLength(0);
  });

  it("远端缺失 → 直接新增写入", () => {
    const r = diffManifest([{ path: "/x", content: A }], {});
    expect(r.toWrite).toEqual([{ path: "/x", content: A, expectedPrevHash: undefined }]);
  });

  it("远端等于上次基线且真源更新 → 正常推进覆盖（带 expectedPrevHash）", () => {
    const r = diffManifest(
      [{ path: "/x", content: B, baselineHash: hA }],
      { "/x": hA },
    );
    expect(r.toWrite).toEqual([{ path: "/x", content: B, expectedPrevHash: hA }]);
    expect(r.conflicts).toHaveLength(0);
  });

  it("容器内手工改动导致远端偏离基线 → 冲突而非覆盖（防盲目覆盖）", () => {
    const r = diffManifest(
      [{ path: "/x", content: B, baselineHash: hA }],
      { "/x": hC },
    );
    expect(r.conflicts).toEqual([
      { path: "/x", remoteHash: hC, baselineHash: hA },
    ]);
    expect(r.toWrite).toHaveLength(0);
  });

  it("从未同步过但远端已有不同内容 → 视为冲突，保护用户既有配置", () => {
    const r = diffManifest([{ path: "/x", content: A }], { "/x": hC });
    expect(r.conflicts).toHaveLength(1);
    expect(r.conflicts[0].baselineHash).toBeUndefined();
  });

  it("远端多余文件仅在 managedPaths 内才删除，用户自有文件不动", () => {
    const r = diffManifest([], {
      "/root/.claude/skills/old/SKILL.md": hA,
      "/root/.bashrc": hC,
    }, ["/root/.claude/skills/old/SKILL.md"]);
    expect(r.toDelete).toEqual(["/root/.claude/skills/old/SKILL.md"]);
  });
});
