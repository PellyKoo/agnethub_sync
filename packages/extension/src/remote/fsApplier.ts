import * as fs from "fs";
import * as path from "path";
import { sha256, stripBom, verifySerialized } from "core";
import { sha256File } from "./envProbe";

export interface ApplyWrite {
  path: string;
  content: string;
  expectedPrevHash?: string;
}

export interface ApplyResult {
  applied: string[];
  conflicts: string[];
  backupDir: string;
}

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

/** 备份文件名：以父目录哈希前缀避免不同目录同名文件相互覆盖 */
function backupPathFor(backupDir: string, absPath: string): string {
  const dirTag = sha256(path.dirname(absPath)).slice(0, 12);
  return path.join(backupDir, `${dirTag}__${path.basename(absPath)}.bak`);
}

async function backupFile(backupDir: string, absPath: string): Promise<void> {
  await fs.promises.mkdir(backupDir, { recursive: true });
  await fs.promises.copyFile(absPath, backupPathFor(backupDir, absPath));
}

/** 原子写盘：临时文件 + rename，强制无 BOM UTF-8 */
async function atomicWrite(absPath: string, content: string): Promise<void> {
  await fs.promises.mkdir(path.dirname(absPath), { recursive: true });
  const tmp = `${absPath}.agenthub-tmp`;
  await fs.promises.writeFile(tmp, content, "utf8");
  await fs.promises.rename(tmp, absPath);
}

/**
 * 容器内执行增量写入：
 * - 剥 BOM + JSON/TOML 反序列化校验，格式损坏直接抛错中止；
 * - expectedPrevHash 不匹配（容器内被手工改动）→ 记入 conflicts，绝不盲目覆盖；
 * - 覆盖 / 删除前自动留 .bak 备份。
 */
export async function applyFiles(
  writes: readonly ApplyWrite[],
  deletes: readonly string[],
  backupRoot: string,
): Promise<ApplyResult> {
  const backupDir = path.join(backupRoot, timestamp());
  const applied: string[] = [];
  const conflicts: string[] = [];

  for (const w of writes) {
    const content = stripBom(w.content);
    verifySerialized(w.path, content); // 解析失败会抛错，中止本轮，防止写坏文件

    const prev = await sha256File(w.path);
    if (w.expectedPrevHash !== undefined && prev !== w.expectedPrevHash) {
      conflicts.push(w.path);
      continue;
    }
    if (prev !== undefined) {
      await backupFile(backupDir, w.path);
    }
    await atomicWrite(w.path, content);
    applied.push(w.path);
  }

  for (const d of deletes) {
    const prev = await sha256File(d);
    if (prev === undefined) continue;
    await backupFile(backupDir, d);
    await fs.promises.rm(d, { force: true });
    applied.push(d);
  }

  return { applied, conflicts, backupDir };
}
