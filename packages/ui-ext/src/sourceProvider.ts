import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { stripBom, type McpTemplate, type SkillsSourceFile, type TargetId } from "core";

/** profiles.json：按容器名/主机名匹配的环境变量与启用清单 */
export interface ProfileEntry {
  match?: { hostname?: string; homeDir?: string };
  env?: Record<string, string>;
  targets?: TargetId[];
}

export interface ProfilesFile {
  profiles: Record<string, ProfileEntry>;
}

export interface SourceBundle {
  root: string;
  skills: SkillsSourceFile[];
  template: McpTemplate;
  profiles: ProfilesFile | undefined;
}

/** 本机唯一真源默认根：~/AgentHub */
export function defaultSourceRoot(): string {
  return path.join(os.homedir(), "AgentHub");
}

export function resolveSourceRoot(configured: string | undefined): string {
  const trimmed = (configured ?? "").trim();
  return trimmed !== "" ? trimmed : defaultSourceRoot();
}

async function existsDir(p: string): Promise<boolean> {
  try {
    return (await fs.promises.stat(p)).isDirectory();
  } catch {
    return false;
  }
}

async function walkSkills(
  dir: string,
  base: string,
  out: SkillsSourceFile[],
): Promise<void> {
  const entries = await fs.promises.readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) {
      await walkSkills(abs, base, out);
    } else if (e.isFile()) {
      const relPath = path.relative(base, abs).replace(/\\/g, "/");
      out.push({
        relPath,
        content: await fs.promises.readFile(abs, "utf8"),
      });
    }
  }
}

/** 读取本机真源：skills/ 目录 + mcp.template.json + 可选 profiles.json */
export async function readSource(root: string): Promise<SourceBundle> {
  if (!(await existsDir(root))) {
    throw new Error(`真源目录不存在：${root}（可创建该目录，或用 agenthub.sourceRoot 指向 Git/网盘镜像目录）`);
  }

  const skills: SkillsSourceFile[] = [];
  const skillsRoot = path.join(root, "skills");
  if (await existsDir(skillsRoot)) {
    await walkSkills(skillsRoot, skillsRoot, skills);
  }

  const templatePath = path.join(root, "mcp.template.json");
  let template: McpTemplate;
  try {
    // 剥离 UTF-8 BOM：Windows 本机编辑的 JSON 偶发带 BOM 头，直接 parse 会失败
    template = JSON.parse(stripBom(await fs.promises.readFile(templatePath, "utf8")));
  } catch (err) {
    throw new Error(`读取 mcp.template.json 失败（${templatePath}）：${String(err)}`);
  }
  if (!template || typeof template !== "object" || typeof template.servers !== "object") {
    throw new Error(`mcp.template.json 缺少 servers 字段：${templatePath}`);
  }

  let profiles: ProfilesFile | undefined;
  const profilesPath = path.join(root, "profiles.json");
  if (await existsFile(profilesPath)) {
    // 文件存在但解析失败必须报错：静默丢掉 profile 会让其中的环境变量
    // （如 HOST_GATEWAY_URL）失效，编译出的容器配置悄悄变成空值。
    try {
      profiles = JSON.parse(stripBom(await fs.promises.readFile(profilesPath, "utf8")));
    } catch (err) {
      throw new Error(`读取 profiles.json 失败（${profilesPath}）：${String(err)}`);
    }
  }

  return { root, skills, template, profiles };
}

async function existsFile(p: string): Promise<boolean> {
  try {
    return (await fs.promises.stat(p)).isFile();
  } catch {
    return false;
  }
}

/** 从模板中扫描全部 ${secret:KEY} 占位符（预检密钥缺失） */
export function findSecretKeys(template: McpTemplate): string[] {
  const text = JSON.stringify(template);
  const re = /\$\{secret:([A-Za-z0-9_.-]+)\}/g;
  const keys = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) keys.add(m[1]);
  return [...keys];
}

/** 模板中 stdio server 依赖的命令清单（供容器 which 预检） */
export function stdioCommands(template: McpTemplate): string[] {
  const cmds = new Set<string>();
  for (const srv of Object.values(template.servers ?? {})) {
    if (srv.transport === "stdio" && typeof srv.command === "string" && srv.command.trim() !== "") {
      cmds.add(srv.command.trim());
    }
  }
  return [...cmds];
}
