import type { InspectInfo } from "../planBuilder";
import type { SourceBundle } from "../sourceProvider";

/**
 * 配置面板状态聚合（纯函数，无 vscode 依赖，可单测）。
 * 面板渲染所需的一切视图数据都在这里整形，密钥只带「是否已设置」，
 * 绝不携带明文值（零落盘原则同样适用于 Webview）。
 */

export interface PanelSkill {
  name: string;
  relPath: string;
  bytes: number;
}

export interface PanelServer {
  name: string;
  transport: string;
  targets: string;
}

export interface PanelProfile {
  name: string;
  match: string;
  targets: string;
}

export interface SecretEntry {
  key: string;
  set: boolean;
}

export interface PanelState {
  settings: {
    sourceRoot: string;
    autoSync: boolean;
  };
  source:
    | {
        ok: true;
        root: string;
        skills: PanelSkill[];
        servers: PanelServer[];
        profiles: PanelProfile[];
      }
    | { ok: false; root: string; error: string };
  secrets: SecretEntry[];
  remote:
    | {
        connected: true;
        homeDir: string;
        platform: string;
        hostname: string;
        envProxy: string;
        missingBins: string[];
        managedFiles: number;
      }
    | { connected: false; error: string };
}

export function buildPanelState(input: {
  settings: { sourceRoot: string; autoSync: boolean };
  source?: SourceBundle;
  sourceError?: string;
  secretStatus: Record<string, boolean>;
  inspect?: InspectInfo & { missingBins?: string[]; fileHashes?: Record<string, string> };
  inspectError?: string;
}): PanelState {
  const { settings } = input;
  const root = settings.sourceRoot;

  const source: PanelState["source"] = input.source
    ? {
        ok: true,
        root: input.source.root,
        skills: input.source.skills.map((s) => ({
          name: s.relPath.split("/")[0],
          relPath: s.relPath,
          bytes: Buffer.byteLength(s.content, "utf8"),
        })),
        servers: Object.entries(input.source.template.servers ?? {}).map(
          ([name, srv]) => ({
            name,
            transport: String(srv.transport ?? "stdio"),
            targets: Array.isArray(srv.targets) ? (srv.targets as string[]).join("/") : "全部工具",
          }),
        ),
        profiles: input.source.profiles
          ? Object.entries(input.source.profiles.profiles ?? {}).map(([name, p]) => ({
              name,
              match: p.match
                ? Object.entries(p.match)
                  .filter(([, v]) => v !== undefined)
                  .map(([k, v]) => `${k}=${v}`)
                  .join("、")
                : "缺省",
              targets: Array.isArray(p.targets) ? p.targets.join("/") : "全部工具",
            }))
          : [],
      }
    : { ok: false, root, error: input.sourceError ?? "真源未就绪" };

  const secrets: SecretEntry[] = Object.keys(input.secretStatus).map((key) => ({
    key,
    set: input.secretStatus[key] === true,
  }));

  const remote: PanelState["remote"] = input.inspect
    ? {
        connected: true,
        homeDir: input.inspect.homeDir,
        platform: input.inspect.platform,
        hostname: input.inspect.hostname ?? "（未检出）",
        envProxy: input.inspect.envProxy ?? "（未检出）",
        missingBins: input.inspect.missingBins ?? [],
        managedFiles: Object.keys(input.inspect.fileHashes ?? {}).length,
      }
    : { connected: false, error: input.inspectError ?? "未连接容器" };

  return { settings, source, secrets, remote };
}
