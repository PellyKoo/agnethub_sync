import type { RenderContext } from "./types";

const SECRET_RE = /\$\{secret:([A-Za-z0-9_.-]+)\}/g;
const VAR_RE = /\$\{([A-Za-z0-9_]+)\}/g;

/**
 * 渲染单个字符串：
 * - `${secret:KEY}` 由 UI 端解出的密钥替换；密钥缺失视为致命错误（宁可中止也不把占位符写进容器）。
 * - `${REMOTE_HOME}` / `${CONTAINER_PROXY}` / `${HOST_GATEWAY_URL}` 等环境变量缺失时替换为空串。
 * - 渲染完成后仍残留任何 `${...}` 形态（如不合规格的密钥名、含空格的变量名）一律抛错：
 *   绝不让未解析的占位符静默透传进容器配置（密钥零落盘的兜底防线）。
 */
export function renderString(tpl: string, ctx: RenderContext): string {
  const out = tpl
    .replace(SECRET_RE, (_all, key: string) => {
      if (!(key in ctx.secrets)) {
        throw new Error(`未解析的密钥占位符 \${secret:${key}}：SecretStorage 中无此密钥`);
      }
      return ctx.secrets[key];
    })
    .replace(VAR_RE, (_all, key: string) => (key in ctx.vars ? ctx.vars[key] : ""));
  const leftover = out.match(/\$\{[^}]*\}/);
  if (leftover) {
    throw new Error(
      `未识别的占位符 ${leftover[0]}：既不是已知环境变量也不是可解析的密钥引用`,
    );
  }
  return out;
}

/** 递归渲染对象 / 数组 / 字符串中的全部占位符（headers、env、args 一并处理） */
export function renderDeep<T>(value: T, ctx: RenderContext): T {
  if (typeof value === "string") {
    return renderString(value, ctx) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => renderDeep(item, ctx)) as unknown as T;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = renderDeep(v, ctx);
    }
    return out as unknown as T;
  }
  return value;
}
