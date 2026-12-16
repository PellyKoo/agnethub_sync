import { describe, expect, it } from "vitest";
import { CORE_VERSION } from "../src";

describe("core smoke", () => {
  it("模块可加载", () => {
    expect(CORE_VERSION).toBe("0.1.0");
  });
});
