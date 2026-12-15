import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { transform } from "../src/transform";

const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), "utf8");
const quicksort = read("../algos/quicksort.ts");
const avl = read("../algos/avl.ts");

// runs instrumented code against a `$` that does nothing
function runStub(code: string): Record<string, unknown> {
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const $ = {
    at: () => undefined,
    test: (_: unknown, v: unknown) => v,
    enter: () => undefined,
    exit: () => undefined,
    anno: () => undefined,
    slot: () => null,
    range: () => null,
    new: (cls: new (...a: unknown[]) => object, args: unknown[]) => new cls(...args),
    xe: (o: Record<PropertyKey, unknown>, k: PropertyKey) => o[k],
    xv: (_: string, v: unknown) => v,
    xt: (o: unknown) => o,
    xn: (v: unknown) => v,
    bind: (_: string, v: unknown) => v,
  };
  const exports: Record<string, unknown> = {};
  new Function("exports", "$", js)(exports, $);
  return exports;
}

describe("transform: quicksort", () => {
  const build = transform("quicksort", quicksort);

  it("strips every directive from the display source", () => {
    expect(build.display).not.toMatch(/@(action|step|fold|role|region)\b/);
    expect(build.display.split("\n").length).toBe(quicksort.split("\n").length - 7);
    expect(build.display).toContain("      i++\n");
  });

  it("finds the spans and the action", () => {
    expect(build.spans.map((s) => [s.name, s.kind, s.params])).toEqual([
      ["quicksort", "action", ["a", "lo", "hi"]],
      ["partition", "call", ["a", "lo", "hi"]],
    ]);
    expect(build.actions).toEqual(["quicksort"]);
  });

  it("every range slices real code out of the display source", () => {
    for (const r of build.ranges) expect(build.display.slice(r.start, r.end).trim()).not.toBe("");
    const texts = build.ranges.map((r) => build.display.slice(r.start, r.end));
    expect(texts).toContain("a[j] < pivot");
    expect(texts).toContain("lo >= hi");
    expect(texts).toContain("let j = lo");
    expect(texts).toContain("j++");
    expect(texts).toContain("[a[i], a[j]] = [a[j], a[i]]");
  });

  it("instruments functions, tests, folds, captions and annotations", () => {
    expect(build.code).toContain("$.enter(0, { a, lo, hi }); try {");
    expect(build.code).toContain("finally { $.exit(1); }");
    expect(build.code).toMatch(/if \(\$\.test\(\$\.at\(\d+, \{ a, lo, hi \}\), lo >= hi\)\) \{ \$\.at\(\d+, \{ a, lo, hi \}\); return \}/);
    expect(build.code).toMatch(/\$\.at\(\d+, \{ a, lo, hi, pivot, i, j \}, true\); i\+\+/);
    expect(build.code).toContain("() => `${a[j]} < pivot ${pivot}?`");
    expect(build.code).toContain('{ name: "smaller", kind: "region", get: () => $.range(a, lo, i, false), needs: ["i"] }');
    expect(build.code).toContain('{ name: "pivot", kind: "role", get: () => $.slot(a, hi) }');
    expect(build.code).toContain('{ name: "active", kind: "region", get: () => $.range(a, lo, hi, true) }');
  });

  it("an annotation needs only the body's own locals: not params, fields, loop locals or typos", () => {
    const src = (expr: string): string =>
      ["/** @action */", "export function f(a: number[], lo: number) {", `  // @region r = a[lo..${expr})`, "  let i = lo", "  let n = 1", "  for (let j = 0; j < 1; j++) {", "    i++", "  }", "}"].join("\n");
    const needs = (expr: string): string | undefined => /needs: (\[.*?\])/.exec(transform("f", src(expr)).code)?.[1];
    expect(needs("i")).toBe('["i"]');
    expect(needs("i + n - i")).toBe('["i","n"]');
    expect(needs("a.i")).toBeUndefined();
    expect(needs("j")).toBeUndefined();
    expect(needs("ii")).toBeUndefined();
  });

  it("never captures a local before its declaration", () => {
    expect(build.code).toMatch(/\$\.at\(\d+, \{ a, lo, hi \}\); const pivot = \$\.bind\("pivot", \$\.xe\(a, hi\)\)/);
    expect(build.code).toMatch(/\$\.at\(\d+, \{ a, lo, hi, pivot \}\); let i = \$\.bind\("i", \$\.xv\("lo", lo\)\)/);
    expect(build.code).toMatch(/\$\.at\(\d+, \{ a, lo, hi, pivot, i \}\); for \(let j = \$\.bind\("j", \$\.xv\("lo", lo\)\)/);
  });

  it("the instrumented module still sorts", () => {
    const a = [5, 2, 9, 1, 5, 6];
    (runStub(build.code).quicksort as (a: number[]) => void)(a);
    expect(a).toEqual([1, 2, 5, 5, 6, 9]);
  });

  it("directives off: same display source and ranges, no folds, captions or annotations", () => {
    const bare = transform("quicksort", quicksort, { directives: false });
    expect(bare.display).toBe(build.display);
    expect(bare.ranges).toEqual(build.ranges);
    expect(bare.sourceHash).toBe(build.sourceHash);
    expect(bare.actions).toEqual(["quicksort"]);
    expect(bare.code).not.toContain("$.anno");
    expect(bare.code).not.toContain(", true)");
    expect(bare.code).not.toContain("() => `");
  });
});

describe("transform: avl", () => {
  const build = transform("avl", avl);

  it("tracks the classes declared in the file", () => {
    expect(build.classes).toEqual(["Node", "Tree"]);
    expect(build.code).toContain("return $.new(Node, [key])");
    expect(build.actions).toEqual(["insert"]);
  });

  it("wraps statements that are not in a block", () => {
    expect(build.code).toMatch(/\{ \$\.at\(\d+, \{ node, key \}\); node\.left = insertAt\(node\.left, key\) \}/);
    expect(build.code).toMatch(/else \{ \$\.at\(\d+, \{ node, key \}, false, \(\) => `\$\{key\} is already in the tree`\); return node \}/);
  });

  it("the instrumented module still builds a balanced tree", () => {
    type N = { key: number; left: N | null; right: N | null };
    const mod = runStub(build.code) as { Tree: new () => { root: N | null }; insert: (t: unknown, k: number) => void };
    const tree = new mod.Tree();
    for (const k of [10, 20, 30]) mod.insert(tree, k);
    expect(tree.root?.key).toBe(20);
    expect(tree.root?.left?.key).toBe(10);
    expect(tree.root?.right?.key).toBe(30);
  });
});

describe("transform: transfers", () => {
  const code = (body: string): string =>
    transform("x", `function f(a: number[], i: number, j: number, c: boolean) {\n${body}\n}`).code;

  it("an element read bound to a local", () => {
    expect(code("  const t = a[i]")).toContain('const t = $.bind("t", $.xe(a, i))');
  });

  it("an element write from an element read", () => {
    expect(code("  a[i] = a[j]")).toContain("a[i] = $.xe(a, j)");
  });

  it("a destructuring swap pairs each target with its source", () => {
    expect(code("  [a[i], a[j]] = [a[j], a[i]]")).toContain("[$.xt(a)[i], $.xt(a)[j]] = [$.xe(a, j), $.xe(a, i)]");
  });

  it("a local written back", () => {
    expect(code("  const t = a[i]\n  a[j] = t")).toContain('a[j] = $.xv("t", t)');
  });

  it("a ternary pushes one token whichever branch runs", () => {
    expect(code("  a[i] = c ? a[j] : 0")).toContain("a[i] = c ? $.xe(a, j) : $.xn(0)");
  });

  it("an index with a side effect is evaluated once", () => {
    expect(code("  a[i] = a[j++]")).toContain("a[i] = $.xe(a, j++)");
  });

  it("computed writes and calls are not transfers", () => {
    const out = code("  a[i] = a[j] + 1\n  const p = f(a, i, j, c)");
    expect(out).toContain("a[i] = a[j] + 1");
    // a computed binding is still marked, with no token, so the local stops holding an item
    expect(out).toContain('const p = $.bind("p", $.xn(f(a, i, j, c)))');
    expect(out).not.toContain("$.xe");
  });

  it("a statement outside a block keeps its braces balanced", () => {
    expect(code("  if (c) a[i] = a[j]")).toMatch(/\{ \$\.at\(\d+, \{ a, i, j, c \}\); a\[i\] = \$\.xe\(a, j\) \}/);
  });

  it("transfers are marked with directives off too", () => {
    expect(transform("quicksort", quicksort, { directives: false }).code).toContain("[$.xe(a, j), $.xe(a, i)]");
  });
});

describe("transform: @inline", () => {
  const src = (helper: string): string =>
    `class Node {\n  height = 1\n  left: Node | null = null\n}\nfunction other(n: Node): number {\n  return n.height\n}\n// @inline\n${helper}\n/** @action */\nexport function go(n: Node): number {\n  return height(n)\n}`;
  const reader = "function height(n: Node | null): number {\n  return n ? n.height : 0\n}";

  it("an inlined function gets no span, no markers and no display trace of the directive", () => {
    const build = transform("x", src(reader));
    expect(build.spans.map((s) => s.name)).toEqual(["other", "go"]);
    expect(build.code).toContain("function height(n: Node | null): number {\n  return n ? n.height : 0\n}");
    expect(build.display).not.toContain("@inline");
  });

  it("holds with directives off: which functions are traced is not presentation", () => {
    const on = transform("x", src(reader));
    const off = transform("x", src(reader), { directives: false });
    expect(off.spans).toEqual(on.spans);
    expect(off.ranges).toEqual(on.ranges);
  });

  it.each([
    ["function height(n: Node): number {\n  n.height = 2\n  return 2\n}", "writes a field on line 9"],
    ["function height(n: Node): number {\n  n.height++\n  return 2\n}", "writes a field on line 9"],
    ["function height(n: Node): number {\n  return other(n)\n}", "calls traced other on line 9"],
    ["function height(n: Node): number {\n  return new Node().height\n}", "creates a tracked object on line 9"],
  ])("rejects an inlined function that is not a pure reader: %#", (helper, why) => {
    expect(() => transform("x", src(helper))).toThrow(why);
  });

  it("rejects @inline on an @action", () => {
    expect(() => transform("x", "// @inline\n/** @action */\nexport function go(): void {\n}")).toThrow("both @action and @inline");
  });
});

describe("transform: errors", () => {
  it("rejects what it can't instrument", () => {
    expect(() => transform("x", "function f(a: number[]) {\n  for (const v of a) v\n}")).toThrow("ForOfStatement on line 2 is not in spike 1");
  });

  it("rejects a directive that attaches to nothing", () => {
    expect(() => transform("x", "// @fold\nconst x = 1")).toThrow("attaches to nothing");
  });
});
