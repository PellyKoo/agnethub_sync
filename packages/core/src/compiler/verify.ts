import * as TOML from "smol-toml";

/**
 * 写盘前的反序列化校验：JSON / TOML 必须能被对应解析器重新解析，
 * 防止模板变量替换或序列化本身产生的格式损坏静默进入容器。
 */
export function verifySerialized(path: string, content: string): void {
  if (path.endsWith(".json")) {
    JSON.parse(content);
  } else if (path.endsWith(".toml")) {
    TOML.parse(content);
  }
  // 其他扩展名（SKILL.md 等）视为纯文本，无需解析校验。
}
