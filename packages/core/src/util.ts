/** POSIX 路径拼接（容器为 Linux，强制 `/` 分隔符） */
export function posixJoin(...parts: string[]): string {
  return parts
    .filter((p) => p !== undefined && p !== null && p !== "")
    .join("/")
    .replace(/\/{2,}/g, "/");
}

/** 剥离 UTF-8 BOM，防止 Windows 本机编辑痕迹污染容器内 CLI 解析 */
export function stripBom(content: string): string {
  return content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
}

/** 容器 homeDir 归一化：统一分隔符、去尾部斜杠 */
export function normalizeHome(homeDir: string): string {
  const unified = homeDir.replace(/\\/g, "/").replace(/\/+$/, "");
  return unified === "" ? "/" : unified;
}

/** 统一 JSON 序列化格式（2 空格缩进、结尾换行、无 BOM） */
export function serializeJson(value: unknown): string {
  return JSON.stringify(value, null, 2) + "\n";
}
