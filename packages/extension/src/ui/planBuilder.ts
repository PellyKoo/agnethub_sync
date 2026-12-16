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
  const home = normalizeHome(homeDir);
  const roots = [geminiSkillsRoot(home), claudeSkillsRoot(home), codexSkillsRoot(home)];
  for (const r of roots) {
    if (remotePath.startsWith(r + "/")) {
      const rel = remotePath.slice(r.length + 1);
      return path.join(sourceRoot, "skills", ...rel.split("/"));
    }
  }
  return undefined;
}
