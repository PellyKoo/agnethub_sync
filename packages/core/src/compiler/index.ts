import type { CompiledFile, McpTemplate, RenderContext, SkillsSourceFile, TargetId } from "../types";
import { normalizeHome } from "../util";
import { compileClaude } from "./claude";
import { compileCodex } from "./codex";
import { compileGemini } from "./gemini";

export const TARGETS: readonly TargetId[] = ["antigravity", "claude-code", "codex"];

/**
 * 单一真源 → 目标容器方言文件的编译入口。
 * homeDir 既作为路径根，也自动填充 `${REMOTE_HOME}` 变量（调用方显式传入的值优先）。
 */
export function compileTarget(
  target: TargetId,
  homeDir: string,
  template: McpTemplate,
  skills: SkillsSourceFile[],
  ctx: RenderContext,
): CompiledFile[] {
  const home = normalizeHome(homeDir);
  const mergedCtx: RenderContext = {
    vars: { REMOTE_HOME: home, ...ctx.vars },
    secrets: ctx.secrets,
  };
  switch (target) {
    case "antigravity":
      return compileGemini(home, template, skills, mergedCtx);
    case "claude-code":
      return compileClaude(home, template, skills, mergedCtx);
    case "codex":
      return compileCodex(home, template, skills, mergedCtx);
    default: {
      const never: never = target;
      throw new Error(`未知目标方言：${String(never)}`);
    }
  }
}

/** 一次编译三个目标工具（Phase 1 验收口径：同一份模板产出三种合法配置） */
export function compileAllTargets(
  homeDir: string,
  template: McpTemplate,
  skills: SkillsSourceFile[],
  ctx: RenderContext,
): Record<TargetId, CompiledFile[]> {
  const out = {} as Record<TargetId, CompiledFile[]>;
  for (const target of TARGETS) {
    out[target] = compileTarget(target, homeDir, template, skills, ctx);
  }
  return out;
}

export { compileClaude, claudeMcpConfigPath, claudeSkillsRoot } from "./claude";
export { compileCodex, codexConfigPath, codexSkillsRoot } from "./codex";
export { compileGemini, geminiMcpConfigPath, geminiSkillsRoot } from "./gemini";
export { serversFor } from "./shared";
