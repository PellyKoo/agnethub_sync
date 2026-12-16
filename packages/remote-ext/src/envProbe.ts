import { exec } from "child_process";
import { createHash } from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

export interface ProbeEnvInfo {
  homeDir: string;
  platform: string;
  envProxy: string | undefined;
  hostname: string;
}

/** 探测容器内 $HOME / 代理变量 / 主机名 */
export function probeEnv(): ProbeEnvInfo {
  const envProxy =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    undefined;
  return {
    homeDir: os.homedir(),
    platform: process.platform,
    envProxy,
    hostname: os.hostname(),
  };
}

/** 展开 `~` 前缀路径为绝对路径 */
export function expandHome(p: string, homeDir: string = os.homedir()): string {
  if (p === "~") return homeDir;
  if (p.startsWith("~/") || p.startsWith("~\\")) {
    return path.join(homeDir, p.slice(2));
  }
  return p;
}

/** `which`/`where` 预检：容器缺 uvx/npx 时提前高亮，避免 stdio MCP 运行时静默失败 */
export function commandExists(command: string): Promise<boolean> {
  return new Promise((resolve) => {
    const checker = process.platform === "win32" ? "where" : "which";
    exec(`${checker} ${JSON.stringify(command)}`, (err) => resolve(!err));
  });
}

export async function sha256File(absPath: string): Promise<string | undefined> {
  try {
    const content = await fs.promises.readFile(absPath, "utf8");
    return createHash("sha256").update(content, "utf8").digest("hex");
  } catch {
    return undefined;
  }
}

/**
 * 对请求的路径集合计算哈希清单：
 * - 文件 → 单条记录；
 * - 目录（如 skills 根）→ 递归收集每个文件的哈希；
 * - 不存在 → 无记录。
 * 键统一为 POSIX 分隔符，与编译器产物路径一致。
 */
export async function hashPaths(
  requested: readonly string[],
  homeDir: string = os.homedir(),
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const req of requested) {
    await collectHashes(expandHome(req, homeDir), out);
  }
  return out;
}

async function collectHashes(absPath: string, out: Record<string, string>): Promise<void> {
  let st: fs.Stats;
  try {
    st = await fs.promises.stat(absPath);
  } catch {
    return; // 路径不存在 → 视为无现有文件
  }
  if (st.isFile()) {
    const h = await sha256File(absPath);
    if (h !== undefined) out[posixify(absPath)] = h;
    return;
  }
  if (st.isDirectory()) {
    const entries = await fs.promises.readdir(absPath, { withFileTypes: true });
    for (const e of entries) {
      if (e.name.includes(".agenthub-tmp")) continue; // 原子写的临时文件不计入漂移检测
      await collectHashes(path.join(absPath, e.name), out);
    }
  }
}

function posixify(p: string): string {
  return p.replace(/\\/g, "/");
}
