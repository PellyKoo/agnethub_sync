import { createHash } from "crypto";
import type { CompiledFile } from "./types";

export function sha256(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

export interface DesiredFile extends CompiledFile {
  /** 上次同步成功时该文件内容的 SHA-256（三向冲突检测的本地基线） */
  baselineHash?: string;
}

/** 远端 inspect 返回的现有文件哈希清单 */
export type RemoteManifest = Record<string, string>;

export interface DiffResult {
  /** 远端与真源一致，无需写入 */
  unchanged: string[];
  /** 可安全写入的增量 */
  toWrite: { path: string; content: string; expectedPrevHash?: string }[];
  /** 远端存在、已不在真源中、且上次由插件管理过 → 应删除 */
  toDelete: string[];
  /** 远端内容既不是上次同步基线、也不等于真源 → 漂移冲突，禁止盲目覆盖 */
  conflicts: { path: string; remoteHash: string; baselineHash?: string }[];
}

/**
 * 双向漂移保护的核心：
 * - 远端缺失 → 新增写入；
 * - 远端哈希 == 期望内容哈希 → 跳过；
 * - 远端哈希 == 上次同步基线 → 真源已更新，正常推进覆盖；
 * - 远端哈希与两者都不一致 → 冲突（容器内被手工改过），交由上层弹三选一；
 * - 删除仅限 managedPaths 内（插件自己写入过的文件），绝不碰用户自有文件。
 */
export function diffManifest(
  desired: DesiredFile[],
  remote: RemoteManifest,
  managedPaths: readonly string[] = [],
): DiffResult {
  const desiredPaths = new Set(desired.map((d) => d.path));
  const managed = new Set(managedPaths);
  const unchanged: string[] = [];
  const toWrite: DiffResult["toWrite"] = [];
  const conflicts: DiffResult["conflicts"] = [];

  for (const d of desired) {
    const desiredHash = sha256(d.content);
    const remoteHash = remote[d.path];
    if (remoteHash === undefined) {
      toWrite.push({ path: d.path, content: d.content });
    } else if (remoteHash === desiredHash) {
      unchanged.push(d.path);
    } else if (d.baselineHash === undefined || d.baselineHash !== remoteHash) {
      conflicts.push({ path: d.path, remoteHash, baselineHash: d.baselineHash });
    } else {
      toWrite.push({ path: d.path, content: d.content, expectedPrevHash: d.baselineHash });
    }
  }

  const toDelete = Object.keys(remote).filter(
    (p) => !desiredPaths.has(p) && managed.has(p),
  );

  return { unchanged, toWrite, toDelete, conflicts };
}
