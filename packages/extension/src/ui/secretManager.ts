import * as vscode from "vscode";

export class SecretManager {
  constructor(private readonly storage: vscode.SecretStorage) {}

  /** 逐个读取所需密钥；缺失即抛错（占位符绝不落盘） */
  async getRequired(keys: readonly string[]): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const key of keys) {
      const value = await this.storage.get(key);
      if (value === undefined) {
        throw new Error(
          `密钥 ${key} 未配置：请先执行「AgentHub: Set Secret」命令设置后再同步`,
        );
      }
      out[key] = value;
    }
    return out;
  }

  /** 面板用：只查「是否已设置」，不返回明文值 */
  async has(key: string): Promise<boolean> {
    return (await this.storage.get(key)) !== undefined;
  }

  /** 面板用：写入密钥（值仅在内存中转，不落盘） */
  async store(key: string, value: string): Promise<void> {
    await this.storage.store(key, value);
  }

  /** 面板用：删除密钥 */
  async delete(key: string): Promise<void> {
    await this.storage.delete(key);
  }
}

/** 交互式录入密钥：SecretStorage 持久化，绝不写入真源目录 */
export async function promptAndStoreSecret(
  storage: vscode.SecretStorage,
): Promise<void> {
  const key = await vscode.window.showInputBox({
    prompt: "密钥名称（模板中以 ${secret:NAME} 引用）",
    placeHolder: "DOCS_API_KEY",
    ignoreFocusOut: true,
  });
  if (!key) return;
  const value = await vscode.window.showInputBox({
    prompt: `密钥 ${key} 的值（仅存入本机 SecretStorage）`,
    password: true,
    ignoreFocusOut: true,
  });
  if (value === undefined) return;
  await storage.store(key, value);
  vscode.window.showInformationMessage(`AgentHub：密钥 ${key} 已存入本机密钥库`);
}
