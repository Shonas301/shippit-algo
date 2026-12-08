import { describe, expect, it } from "vitest";
import { strip, template } from "../src/directives";

describe("strip", () => {
  it("removes directive lines and trailing directives", () => {
    const src = ["/** @action */", "export function f(a: number[]) {", "  // @step \"go {a[0]}\"", "  a[0] = 1", "  a[1] = 2 // @fold", "}"].join("\n");
    const { display, directives } = strip(src);
    expect(display).toBe(["export function f(a: number[]) {", "  a[0] = 1", "  a[1] = 2", "}"].join("\n"));
    expect(directives).toEqual([
      { kind: "action", line: 0 },
      { kind: "step", line: 1, text: "go {a[0]}" },
      { kind: "fold", line: 2 },
    ]);
  });

  it("parses roles and regions", () => {
    const src = ["function f() {", "  // @role pivot = a[hi]", "  // @region smaller = a[lo..i)", "  // @region active = a[lo..hi]", "  return", "}"].join("\n");
    expect(strip(src).directives).toEqual([
      { kind: "role", line: 1, name: "pivot", struct: "a", from: "hi", to: undefined, closed: true },
      { kind: "region", line: 1, name: "smaller", struct: "a", from: "lo", to: "i", closed: false },
      { kind: "region", line: 1, name: "active", struct: "a", from: "lo", to: "hi", closed: true },
    ]);
  });

  it("skips blank lines when attaching", () => {
    expect(strip("// @fold\n\nx = 1").directives).toEqual([{ kind: "fold", line: 1 }]);
  });

  it("is loud", () => {
    expect(() => strip("// @wat\nx = 1")).toThrow("unknown directive");
    expect(() => strip("// @span \"x\"\nx = 1")).toThrow("not in spike 1");
    expect(() => strip("x = 1\n// @fold")).toThrow("has no code after it");
    expect(() => strip("// @step go\nx = 1")).toThrow("expected a quoted caption");
    expect(() => strip("// @region r = a[i]\nx = 1")).toThrow("needs from..to");
  });
});

describe("template", () => {
  it("turns braces into interpolations", () => {
    expect(template("{a[j]} < pivot {pivot}?")).toBe("`${a[j]} < pivot ${pivot}?`");
  });

  it("escapes backticks", () => {
    expect(template("a ` b")).toBe("`a \\` b`");
  });
});
