import { describe, expect, it } from "vitest";
import { renderDeep, renderString } from "../src/template";

const ctx = {
  vars: { REMOTE_HOME: "/root", CONTAINER_PROXY: "http://proxy:7890" },
  secrets: { DOCS_API_KEY: "sk-123" },
};

describe("renderString", () => {
  it("替换环境变量与密钥占位符", () => {
    expect(
      renderString("${REMOTE_HOME}/data/app.db", ctx),
    ).toBe("/root/data/app.db");
    expect(renderString("Bearer ${secret:DOCS_API_KEY}", ctx)).toBe(
      "Bearer sk-123",
    );
  });

  it("混合占位符一次完成替换", () => {
    expect(
      renderString(
        "uvx mcp-server-sqlite --db-path ${REMOTE_HOME}/db --proxy ${CONTAINER_PROXY} --key ${secret:DOCS_API_KEY}",
        ctx,
      ),
    ).toBe(
      "uvx mcp-server-sqlite --db-path /root/db --proxy http://proxy:7890 --key sk-123",
    );
  });

  it("缺失的环境变量替换为空串（容器可能没有代理）", () => {
    expect(renderString("p=${CONTAINER_PROXY}", { vars: {}, secrets: {} })).toBe(
      "p=",
    );
  });

  it("缺失的密钥抛错：占位符绝不落盘进容器", () => {
    expect(() =>
      renderString("Bearer ${secret:MISSING}", { vars: {}, secrets: {} }),
    ).toThrow(/MISSING/);
  });

  it("不合规格的占位符（如密钥名含空格）不静默透传进产物", () => {
    expect(() =>
      renderString("Bearer ${secret:BAD KEY}", ctx),
    ).toThrow(/占位符/);
    expect(() => renderString("a ${foo bar} b", ctx)).toThrow(/占位符/);
  });
});

describe("renderDeep", () => {
  it("递归渲染 headers / env / args 嵌套结构", () => {
    const rendered = renderDeep(
      {
        url: "${HOST_GATEWAY_URL}/mcp",
        headers: { Authorization: "Bearer ${secret:DOCS_API_KEY}" },
        args: ["--db-path", "${REMOTE_HOME}/data/app.db"],
        env: { HTTP_PROXY: "${CONTAINER_PROXY}" },
      },
      { ...ctx, vars: { ...ctx.vars, HOST_GATEWAY_URL: "http://172.17.0.1:8787" } },
    );
    expect(rendered).toEqual({
      url: "http://172.17.0.1:8787/mcp",
      headers: { Authorization: "Bearer sk-123" },
      args: ["--db-path", "/root/data/app.db"],
      env: { HTTP_PROXY: "http://proxy:7890" },
    });
  });

  it("非字符串标量原样返回", () => {
    expect(renderDeep(42, ctx)).toBe(42);
    expect(renderDeep(null, ctx)).toBeNull();
  });
});
