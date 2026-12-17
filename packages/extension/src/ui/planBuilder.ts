import * as path from "path";
import {
  TARGETS,
  claudeSkillsRoot,
  codexSkillsRoot,
  compileTarget,
  diffManifest,
  geminiSkillsRoot,
  normalizeHome,
  sha256,
} from "core";
import type { DesiredFile } from "core";
import type { SourceBundle } from "./sourceProvider";
import type { ProfileEntry } from "./sourceProvider";

export interface InspectInfo {
  homeDir: string;
  platform: string;
  envProxy?: string;
  hostname?: string;
  missingBins?: string[];
  fileHashes?: Record<string, string>;
}

/** 基线持久化结构：identity → path → 上次同步成功时的内容哈希 */
export type BaselineMap = Record<string, Record<string, string>>;

export interface SyncPlan {
  identity: string;
  writes: { path: string; content: string; expectedPrevHash?: string }[];
  deletes: string[];
  unchanged: string[];
  conflicts: { path: string; remoteHash: string; desiredContent: string }[];
  /** 本次同步成功后应持久化的完整基线（per identity） */
  newBaselines: BaselineMap;
  varsUsed: Record<string, string>;
  checkBins: string[];
}

/** 按 hostname / homeDir 匹配 profile，缺省回退 default（homeDir 归一化后比较，容忍尾部斜杠） */
export function pickProfile(
  profiles: SourceBundle["profiles"],
  inspect: InspectInfo,
): ProfileEntry | undefined {
  if (!profiles) return undefined;
  const homeDir = normalizeHome(inspect.homeDir);
  const entries = Object.values(profiles.profiles ?? {});
  return (
    entries.find(
      (p) =>
        p.match &&
        ((p.match.hostname && p.match.hostname === inspect.hostname) ||
          (p.match.homeDir && normalizeHome(p.match.homeDir) === homeDir)),
    ) ?? profiles.profiles?.default
  );
}

function effectiveTargets(entry: ProfileEntry | undefined): readonly string[] {
  const t = entry?.targets;
  if (!t || t.length === 0) return TARGETS;
  const valid = [...new Set(t)].filter((x) =>
    (TARGETS as readonly string[]).includes(x),
  );
  if (valid.length === 0) {
    // 显式 targets 全部非法时若放任返回空集合，desired 为空 → 同步会删除
    // 全部受管文件。宁可中止并给出可读错误。
    throw new Error(
      `profiles.json 的 targets 配置无有效值（${t.join(", ")}），有效取值：antigravity / claude-code / codex`,
    );
  }
  return valid;
}

/**
 * 纯函数：容器 inspect 结果 + 本机真源 + 密钥 + 历史基线 → 同步计划。
 * UI 端调度器只负责 RPC 与交互，决策全部在这里（可单测）。
 */
export function buildSyncPlan(input: {
  inspect: InspectInfo;
  source: SourceBundle;
  secrets: Record<string, string>;
  baselines: BaselineMap;
}): SyncPlan {
  const { inspect, source, secrets, baselines } = input;
  // 归一化 homeDir（去尾部斜杠、统一分隔符）：路径根与 ${REMOTE_HOME} 变量必须同源，
  // 否则 Windows 风格输入会把反斜杠渲染进容器内配置。
  const homeDir = normalizeHome(inspect.homeDir);
  const identity = `${inspect.platform}:${homeDir}`;
  const profile = pickProfile(source.profiles, inspect);

  const vars: Record<string, string> = {
    REMOTE_HOME: homeDir,
    ...(inspect.envProxy ? { CONTAINER_PROXY: inspect.envProxy } : {}),
    ...(profile?.env ?? {}),
  };

  const baseline = baselines[identity] ?? {};

  const desired: DesiredFile[] = [];
  for (const target of effectiveTargets(profile)) {
    const files = compileTarget(
      target as never,
      homeDir,
      source.template,
      source.skills,
      { vars, secrets },
    );
    // 挂上上次同步基线哈希：远端仍等于基线而真源已更新时，
    // diffManifest 才能走「正常推进覆盖（expectedPrevHash）」而非误判冲突。
    desired.push(...files.map((f) => ({ ...f, baselineHash: baseline[f.path] })));
  }

  const remote = inspect.fileHashes ?? {};
  const { toWrite, toDelete, unchanged, conflicts } = diffManifest(
    desired,
    remote,
    Object.keys(baseline),
  );
  const desiredContentByPath = new Map(desired.map((d) => [d.path, d.content]));

  // 新基线 = 本次期望内容的哈希（unchanged 时与远端一致；写入后即新内容）
  const newBaseline: Record<string, string> = {};
  for (const d of desired) {
    newBaseline[d.path] = sha256(d.content);
  }
  for (const d of toDelete) delete newBaseline[d];

  return {
    identity,
    writes: toWrite,
    deletes: toDelete,
    unchanged,
    conflicts: conflicts.map((c) => ({
      path: c.path,
      remoteHash: c.remoteHash,
      desiredContent: desiredContentByPath.get(c.path) ?? "",
    })),
    newBaselines: { [identity]: newBaseline },
    varsUsed: vars,
    checkBins: [],
  };
}

/**
 * 反向回写映射：容器内 skills 文件 → 本机真源 skills/ 下的对应文件路径。
 * MCP 配置等编译产物不属于真源，返回 undefined（不提供「拉回本机」选项）。
 */
export function sourceFileForRemotePath(
  remotePath: string,
  homeDir: string,
  sourceRoot: string,
): string | undefined {
  const rel = skillRelForRemotePath(remotePath, homeDir);
  if (!rel) return undefined;
  return path.join(sourceRoot, "skills", ...rel.split("/"));
}

/** 容器路径 → 真源 skills 相对路径（非 skills 路径返回 undefined） */
function skillRelForRemotePath(remotePath: string, homeDir: string): string | undefined {
  const home = normalizeHome(homeDir);
  const roots = [geminiSkillsRoot(home), claudeSkillsRoot(home), codexSkillsRoot(home)];
  for (const r of roots) {
    if (remotePath.startsWith(r + "/")) {
      return remotePath.slice(r.length + 1);
    }
  }
  return undefined;
}

/* ------------------------------------------------------------------ */
/* 容器 → 本机真源（反向同步计划）                                      */
/* ------------------------------------------------------------------ */

export interface PullItem {
  remotePath: string;
  localPath: string;
  remoteHash: string;
}

export interface PullConflictItem extends PullItem {
  localHash: string;
}

export interface PullPlan {
  identity: string;
  homeDir: string;
  /** 容器较新（本地真源仍等于基线）→ 拉回覆盖本地 */
  pulls: PullItem[];
  /** 容器新增（本地真源无对应文件）→ 拉回新增 */
  newFiles: PullItem[];
  /** 容器与本地真源都改过 → 三选一（覆盖本地 / 保留本地 / Diff） */
  conflicts: PullConflictItem[];
  /** 基线存在但容器已删除 → 报告，绝不自动删本地 */
  remoteGone: string[];
  /** 容器内 MCP 配置（编译产物）路径 → 拉回为脱敏快照，不覆盖模板 */
  snapshots: string[];
  /** 拉回成功后应更新进基线的 { 远端路径: 容器哈希 } */
  newBaselinePatch: Record<string, string>;
}

/**
 * 纯函数：容器 inspect 哈希清单 + 本机真源 + 基线 → 反向拉回计划。
 * skills 逐文件三向判定（容器哈希 / 基线哈希 / 本地真源内容哈希）：
 * - 容器未变或与本地一致 → 不动；
 * - 容器变、本地未动 → 拉回；
 * - 容器新增 → 拉回新增；
 * - 双边都变 → 冲突三选一；
 * - 容器删除 → 仅报告。
 */
export function buildPullPlan(input: {
  inspect: InspectInfo;
  source: SourceBundle;
  baselines: BaselineMap;
}): PullPlan {
  const { inspect, source, baselines } = input;
  const homeDir = normalizeHome(inspect.homeDir);
  const identity = `${inspect.platform}:${homeDir}`;
  const baseline = baselines[identity] ?? {};
  const remote = inspect.fileHashes ?? {};

  // 本地真源 skills 内容哈希（skills 原样拷贝，真源哈希 = 编译产物哈希）
  const localHashByRel = new Map(source.skills.map((s) => [s.relPath, sha256(s.content)]));

  const pulls: PullItem[] = [];
  const newFiles: PullItem[] = [];
  const conflicts: PullConflictItem[] = [];
  const remoteGone: string[] = [];
  const newBaselinePatch: Record<string, string> = {};
  const snapshots: string[] = [];

  // 1. 基线路径：容器是否还持有
  for (const p of Object.keys(baseline)) {
    const rel = skillRelForRemotePath(p, homeDir);
    if (rel === undefined) continue; // MCP 配置等，交由快照逻辑
    if (!(p in remote)) remoteGone.push(p);
  }

  // 2. 容器现存文件逐个判定
  for (const [p, remoteHash] of Object.entries(remote)) {
    const rel = skillRelForRemotePath(p, homeDir);
    if (rel === undefined) continue;
    const localHash = localHashByRel.get(rel);
    const baselineHash = baseline[p];
    const localPath = path.join(source.root, "skills", ...rel.split("/"));
    if (localHash === undefined) {
      // 本地真源无此文件：容器新增（或本地曾删除）→ 拉回
      newFiles.push({ remotePath: p, localPath, remoteHash });
      newBaselinePatch[p] = remoteHash;
      continue;
    }
    if (remoteHash === localHash) continue; // 容器与本地一致
    if (baselineHash !== undefined && remoteHash === baselineHash) {
      continue; // 容器未变、本地变过 → 本地为准（正向同步会推进）
    }
    if (baselineHash === undefined || localHash === baselineHash) {
      // 无基线或本地未动 → 容器较新，拉回
      pulls.push({ remotePath: p, localPath, remoteHash });
      newBaselinePatch[p] = remoteHash;
    } else {
      conflicts.push({ remotePath: p, localPath, remoteHash, localHash });
    }
  }

  // 3. MCP 配置（编译产物）：拉回为脱敏快照，绝不覆盖 mcp.template.json
  for (const p of Object.keys(remote)) {
    if (skillRelForRemotePath(p, homeDir) === undefined) snapshots.push(p);
  }

  return { identity, homeDir, pulls, newFiles, conflicts, remoteGone, snapshots, newBaselinePatch };
}
