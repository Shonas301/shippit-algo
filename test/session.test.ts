import { describe, expect, it, vi } from "vitest";
import type { Trace } from "../src/contract";
import { Player } from "../src/player";
import { Session as Runtime } from "../src/runtime";
import { compile, moduleSource, Session } from "../src/session";
import { project } from "../src/store";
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

describe("session: a queue the code makes", () => {
  const src = `/** @action */
export function f(): number {
  const q: number[] = []
  q.push(4)
  q.push(2)
  const top = q[0]
  q[0] = q[q.length - 1]
  q.pop() // @fold
  return top
}
`;

  it("the popped item is held by its local, the last item moves up, and the run undoes to nothing", () => {
    const s = new Session(transform("f", src));
    const trace = s.run("f", []);
    expect(s.returned).toBe(4);
    const pop = trace.steps.find((st) => st.ops.some((o) => o.o === "del"))!;
    expect(pop.ops.map((o) => o.o)).toEqual(["move", "move", "del"]);
    expect(pop.ops[0]).toMatchObject({ from: { s: "q", k: 0 }, to: { k: "top" } });
    expect(pop.ops[1]).toMatchObject({ from: { s: "q", k: 1 }, to: { s: "q", k: 0 } });
    const p = new Player(trace);
    while (p.next());
    expect(p.store.struct("q")).toEqual({ shape: "seq", items: [{ id: "q:1", v: 2 }] });
    while (p.prev());
    expect(p.store.snapshot()).toEqual(trace.init);
    expect(trace.init).toEqual({});
  });

  it("a second run makes its own queue under the next free name, and the first one stays", () => {
    const s = new Session(transform("f", src));
    s.run("f", []);
    const second = s.run("f", []);
    expect(second.init.q).toEqual({ shape: "seq", items: [{ id: "q:1", v: 2 }] });
    expect(second.steps.flatMap((st) => st.ops).filter((o) => o.o === "new" && o.shape === "seq")).toEqual([
      { o: "new", s: "q#2", shape: "seq" },
    ]);
    expect(s.real()).toEqual({ q: [2], "q#2": [2] });
    const p = new Player(second);
    while (p.next());
    while (p.prev());
    expect(p.store.snapshot()).toEqual(second.init);
  });

  it("a local that holds a record is set to the record's fields", () => {
    const rec = `/** @action */
export function g(): number {
  const q: { v: string; d: number }[] = []
  q.push({ v: "x", d: 2 })
  const e = q.pop()
  return e.d
}
`;
    const s = new Session(transform("g", rec));
    const trace = s.run("g", []);
    expect(s.returned).toBe(2);
    const ops = trace.steps.flatMap((st) => st.ops);
    expect(ops).toContainEqual({ o: "ins", at: { s: "q", k: 0 }, item: { id: "q:0", v: { $rec: { v: "x", d: 2 } } } });
    expect(ops).toContainEqual({ o: "del", at: { s: "q", k: 0 }, was: { id: "q:0", v: { $rec: { v: "x", d: 2 } } } });
    expect(ops).toContainEqual({ o: "set", at: { s: "frame0", k: "e" }, v: { $rec: { v: "x", d: 2 } } });
    const p = new Player(trace);
    while (p.next());
    expect(p.store.struct("q")).toEqual({ shape: "seq", items: [] });
    while (p.prev());
    expect(p.store.snapshot()).toEqual(trace.init);
  });
});

describe("session: a local that holds a record on a cycle", () => {
  const src = `/** @action */
export function f(): number {
  const n: any = { d: 1, parent: null }
  n.parent = n
  const d = n.d
  return d
}
`;

  it("runs, and steps to the end and back", () => {
    const s = new Session(transform("f", src));
    const trace = s.run("f", []);
    expect(s.returned).toBe(1);
    expect(trace.steps.flatMap((st) => st.ops)).toContainEqual({
      o: "set",
      at: { s: "frame0", k: "n" },
      v: { $rec: { d: 1, parent: { $opaque: "object" } } },
      was: { $rec: { d: 1, parent: null } },
    });
    const p = new Player(trace);
    while (p.next());
    while (p.prev());
    expect(p.store.snapshot()).toEqual(trace.init);
  });
});

describe("session: keys and locals named like an Object.prototype member", () => {
  const src = `/** @action */
export function f(k: string): number {
  const m = new Map<string, number>()
  const seen = new Set<string>()
  m.set(k, 1)
  m.set(k, 2)
  seen.add(k)
  const n = m.get(k)!
  m.delete(k)
  m.set(k, 3)
  return n
}
`;
  const skip = (s: string): boolean => s.startsWith("frame") || s.startsWith("anno:");
  // to the end, against the real structures, and back; then the same through a clone and through json
  const check = (s: Session, trace: Trace): void => {
    for (const t of [trace, structuredClone(trace), JSON.parse(JSON.stringify(trace)) as Trace]) {
      expect(t).toEqual(trace);
      const p = new Player(t);
      while (p.next());
      expect(Object.entries(project(p.store.snapshot(), skip))).toEqual(Object.entries(s.real()));
      while (p.prev());
      expect(p.store.snapshot()).toEqual(trace.init);
    }
  };

  it.each(["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"])("%s as a key of a map and a set", (k) => {
    const s = new Session(transform("f", src));
    const trace = s.run("f", [k]);
    expect(s.returned).toBe(2);
    const sets = trace.steps.flatMap((st) => st.ops).filter((o) => o.o === "set" && (o.at.s === "m" || o.at.s === "seen"));
    expect(sets).toEqual([
      { o: "set", at: { s: "m", k }, v: 1 },
      { o: "set", at: { s: "m", k }, v: 2, was: 1 },
      { o: "set", at: { s: "seen", k }, v: true },
      { o: "set", at: { s: "m", k }, was: 2 },
      { o: "set", at: { s: "m", k }, v: 3 },
    ]);
    const real = s.real() as Record<string, Record<string, unknown>>;
    expect(Object.entries(real.m)).toEqual([[k, 3]]);
    expect(Object.entries(real.seen)).toEqual([[k, true]]);
    const p = new Player(trace);
    while (p.next());
    expect(Object.entries((p.store.struct("m") as { vals: object }).vals)).toEqual([[k, 3]]);
    check(s, trace);
  });

  it.each(["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"])("%s as a local, and as a structure's name", (k) => {
    const s = new Session(transform("g", `/** @action */\nexport function g(): void {\n  let ${k} = 1\n  ${k} = 2\n  const end = 0\n}\n`));
    const trace = s.run("g", []);
    expect(trace.steps.flatMap((st) => st.ops).filter((o) => o.o === "set")).toEqual([
      { o: "set", at: { s: "frame0", k }, v: 1 },
      { o: "set", at: { s: "frame0", k }, v: 2, was: 1 },
    ]);
    check(s, trace);
    const made = new Session(transform("h", `/** @action */\nexport function h(): void {\n  const ${k} = new Map([["a", 1]])\n}\n`));
    const t = made.run("h", []);
    expect(Object.keys(made.real())).toEqual([k]);
    check(made, t);
  });
});

describe("session: locals named like the tracer's own structures", () => {
  it("nodes beside a new element, and frame1 beside a call", () => {
    const src = `class N { v: number; constructor(v: number) { this.v = v } }
function id(x: number): number {
  return x
}
/** @action */
export function f(): number {
  const nodes: N[] = []
  const frame1 = new Map<string, number>()
  nodes.push(new N(1))
  frame1.set("a", id(4))
  return frame1.get("a")!
}
`;
    const s = new Session(transform("f", src));
    const trace = s.run("f", []);
    expect(s.returned).toBe(4);
    expect(s.real()).toEqual({
      "nodes#2": [{ $ref: { s: "nodes", k: "n1" } }],
      "frame1#2": { a: 4 },
      nodes: { n1: { cls: "N", f: { v: 1 } } },
    });
    const p = new Player(trace);
    while (p.next());
    expect(project(p.store.snapshot())).toEqual(s.real());
    while (p.prev());
    expect(p.store.snapshot()).toEqual(trace.init);
  });
});

describe("session: a for-of over what a traced function returns", () => {
  const src = `class N { v: number; constructor(v: number) { this.v = v } }
function rest(a: number[]): number[] {
  return [a[1], a[2]]
}
/** @action */
export function f(a: number[]): number {
  const p = a[0]
  let t = p
  for (const x of rest(a)) {
    t += x
  }
  for (const n of [new N(1), new N(2)]) t += n.v
  for (const y of a) t += y
  return t
}
`;

  it("the call, its reads and what it makes belong to the loop's first test", () => {
    const s = new Session(transform("f", src));
    const trace = s.run("f", [s.seq("a", [5, 6, 7])]);
    expect(s.returned).toBe(5 + 13 + 3 + 18);
    const text = (at: number): string => {
      const r = trace.source.ranges[at];
      return trace.source.files[0].text.slice(r.start, r.end);
    };
    const enter = trace.steps.findIndex((st) => st.kind === "enter" && st.span === 1);
    const exit = trace.steps.findIndex((st) => st.kind === "exit" && st.span === 1);
    // the statement before the loop, then the header with the call in it. the header's first step has no op, and stays
    expect(text(trace.steps[enter - 2].at)).toBe("let t = p");
    expect([text(trace.steps[enter - 1].at), trace.steps[enter - 1].kind]).toEqual(["const x of rest(a)", "stmt"]);
    const back = trace.steps[exit + 1];
    expect([text(back.at), back.kind, back.result, back.span]).toEqual(["const x of rest(a)", "test", true, 0]);
    expect(trace.steps.filter((st) => text(st.at) === "const x of rest(a)" && st.kind === "test").map((st) => st.result)).toEqual([true, true, false]);
    const adds = trace.steps.filter((st) => st.ops.some((o) => o.o === "add"));
    expect(adds.map((st) => [text(st.at), st.kind])).toEqual([["const n of [new N(1), new N(2)]", "test"]]);
    const p = new Player(trace);
    while (p.next());
    while (p.prev());
    expect(p.store.snapshot()).toEqual(trace.init);
  });

  it("an object literal as the iterable is a value, not the thunk's block", () => {
    const lit = "/** @action */\nexport function g(): number {\n  let t = 0\n  for (const x of { *[Symbol.iterator]() { yield 1; yield 2 } }) t += x\n  return t\n}\n";
    const s = new Session(transform("g", lit));
    s.run("g", []);
    expect(s.returned).toBe(3);
  });
});
