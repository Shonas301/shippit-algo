import { describe, expect, it, vi } from "vitest";
import { Session as Runtime } from "../src/runtime";
import { compile, moduleSource, Session } from "../src/session";
import { transform } from "../src/transform";
import { INSERTION } from "./cases";

describe("runtime session", () => {
  it("runs the module as a function it is handed, never a string", () => {
    const build = transform("insertion", INSERTION);
    const run = vi.fn((exports: Record<string, unknown>) => {
      exports.insertionSort = () => {};
    });
    const s = new Runtime(build, run);
    expect(run).toHaveBeenCalledWith(expect.any(Object), s.tracer);
    expect(s.mod.insertionSort).toBeTypeOf("function");
  });
});

describe("moduleSource", () => {
  it("wraps compiled js as a function expression of (exports, $)", () => {
    expect(moduleSource("exports.x = 1;")).toMatch(/^function \(exports, \$\) \{\nexports\.x = 1;\n\}$/);
  });

  it("is what node evaluates too, so tests run the shape the browser ships", () => {
    const build = transform("insertion", INSERTION);
    const run = (0, eval)(`(${moduleSource(compile(build.code))})`);
    const a = new Runtime(build, run);
    const b = new Session(build);
    expect(a.run("insertionSort", [a.seq("a", [3, 1, 2])])).toEqual(b.run("insertionSort", [b.seq("a", [3, 1, 2])]));
  });
});
