import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import type { Op, SpanDef, Trace } from "../src/contract";
import { graphStruct, type GraphData } from "../src/graph";
import { Player } from "../src/player";
import { Session } from "../src/session";
import { project } from "../src/store";
import { Tracer } from "../src/tracer";
import { transform } from "../src/transform";
import { INSERTION, MERGE, QUICKSORT } from "./cases";

const xe = (t: Tracer, a: number[], k: number): number => t.xe(a, k) as number;

const defs: SpanDef[] = [
  { id: 0, name: "outer", kind: "action", range: 100, params: [] },
  { id: 1, name: "inner", kind: "call", range: 101, params: [] },
];

describe("tracer: seq", () => {
  it("a destructuring swap is one swap op", () => {
    const t = new Tracer(defs);
    const a = t.seq("a", [5, 3]);
    t.begin();
    t.enter(0, { a });
    t.at(1, { a });
    [a[0], a[1]] = [xe(t, a, 1), xe(t, a, 0)];
    t.exit(0);
    t.finish();
    expect(t.steps.map((s) => s.kind)).toEqual(["enter", "stmt", "exit"]);
    expect(t.steps[1].ops).toEqual([{ o: "swap", a: { s: "a", k: 0 }, b: { s: "a", k: 1 } }]);
    expect(t.steps[1].reads).toEqual([{ s: "a", k: 1 }, { s: "a", k: 0 }]);
    expect(t.steps[1].writes).toEqual([{ s: "a", k: 0 }, { s: "a", k: 1 }]);
    expect(t.real()).toEqual({ a: [3, 5] });
  });

  it("a copy moves the item and leaves an echo", () => {
    const t = new Tracer(defs);
    const a = t.seq("a", [5, 3]);
    t.begin();
    t.enter(0, {});
    t.at(1, {});
    a[0] = xe(t, a, 1);
    t.exit(0);
    t.finish();
    expect(t.steps[1].ops).toEqual([
      { o: "move", from: { s: "a", k: 1 }, to: { s: "a", k: 0 }, was: { id: "a:0", v: 5 }, echo: { id: "a~1", v: 3, echo: true } },
    ]);
  });

  it("a swap of equal values is still a swap", () => {
    const t = new Tracer(defs);
    const a = t.seq("a", [5, 5]);
    t.begin();
    t.enter(0, {});
    t.at(1, {});
    [a[0], a[1]] = [xe(t, a, 1), xe(t, a, 0)];
    t.exit(0);
    t.finish();
    expect(t.steps[1].writes.length).toBe(2);
    expect(t.steps[1].ops).toEqual([{ o: "swap", a: { s: "a", k: 0 }, b: { s: "a", k: 1 } }]);
  });

  it("a three-statement swap is a move and a return apart, a swap when folded", () => {
    const run = (fold: boolean) => {
      const t = new Tracer(defs);
      const a = t.seq("a", [5, 3]);
      t.begin();
      t.enter(0, {});
      t.at(1, {});
      const tmp = t.bind("tmp", xe(t, a, 0)) as number;
      t.at(2, { tmp }, fold);
      a[0] = xe(t, a, 1);
      t.at(3, { tmp }, fold);
      a[1] = t.xv("tmp", tmp) as number;
      t.exit(0);
      t.finish();
      return t;
    };
    const apart = run(false).steps.flatMap((s) => s.ops).filter((o) => o.o === "move" || ("at" in o && o.at.s === "a"));
    // lifted into tmp, the other slides over, tmp is put down
    expect(apart.map((o) => o.o)).toEqual(["move", "move", "move"]);
    expect(apart[0]).toEqual({ o: "move", from: { s: "a", k: 0 }, to: { s: "frame0", k: "tmp" }, echo: { id: "a~1", v: 5, echo: true } });
    expect(apart[2]).toEqual({ o: "move", from: { s: "frame0", k: "tmp" }, to: { s: "a", k: 1 }, was: { id: "a~2", v: 3, echo: true }, lifted: { s: "a", k: 0 } });
    const folded = run(true).steps.flatMap((s) => s.ops).filter((o) => o.o === "swap");
    expect(folded).toEqual([{ o: "swap", a: { s: "a", k: 0 }, b: { s: "a", k: 1 } }]);
    expect(run(true).real()).toEqual(run(false).real());
  });

  it("a held item is dropped when its local is given another value", () => {
    const t = new Tracer(defs);
    const a = t.seq("a", [5, 3]);
    t.begin();
    t.enter(0, {});
    t.at(1, {});
    let tmp = t.bind("tmp", xe(t, a, 0)) as number;
    t.at(2, { tmp });
    a[0] = xe(t, a, 1);
    t.at(3, { tmp });
    tmp = t.bind("tmp", t.xn(9)) as number;
    t.at(4, { tmp });
    t.exit(0);
    t.finish();
    const dels = t.steps.flatMap((s) => s.ops).filter((o) => o.o === "del");
    expect(dels).toEqual([{ o: "del", at: { s: "frame0", k: "tmp" }, was: { id: "a:0", v: 5, from: { s: "a", k: 0 } } }]);
  });

  it("insertion sort: the held key says which slot it left on each lift", () => {
    const s = new Session(transform("insertion", INSERTION));
    const t = s.run("insertionSort", [s.seq("a", [3, 1, 2])]);
    const p = new Player(t);
    const lifts: unknown[] = [];
    for (const st of t.steps) {
      p.next();
      for (const o of st.ops) {
        if (o.o !== "move" || o.from.s !== "a" || !o.to.s.startsWith("frame")) continue;
        expect(p.store.heldBy(o.to)?.from).toEqual(o.from);
        lifts.push(o.from);
      }
    }
    expect(lifts).toEqual([{ s: "a", k: 1 }, { s: "a", k: 2 }]);
  });

  it("a computed write keeps the slot's item", () => {
    const t = new Tracer(defs);
    const a = t.seq("a", [5, 3]);
    t.begin();
    t.enter(0, {});
    t.at(1, {});
    a[0] = a[1] + 1;
    t.exit(0);
    t.finish();
    expect(t.steps[1].ops).toEqual([{ o: "set", at: { s: "a", k: 0 }, v: 4, was: 5 }]);
  });

  it("a local that changed since it was bound carries nothing", () => {
    const t = new Tracer(defs);
    const a = t.seq("a", [5, 3]);
    t.begin();
    t.enter(0, {});
    t.at(1, {});
    let held = t.bind("held", xe(t, a, 0)) as number;
    held = 7;
    a[1] = t.xv("held", held) as number;
    t.exit(0);
    t.finish();
    expect(t.steps[1].ops.filter((o) => "at" in o && o.at.s === "a")).toEqual([{ o: "set", at: { s: "a", k: 1 }, v: 7, was: 3 }]);
  });

  it("tokens do not outlive their statement", () => {
    const t = new Tracer(defs);
    const a = t.seq("a", [5, 3]);
    const plain: number[] = [];
    t.begin();
    t.enter(0, {});
    t.at(1, {});
    plain[0] = xe(t, a, 1);
    t.at(2, {});
    a[0] = 9;
    t.exit(0);
    t.finish();
    expect(t.steps[2].ops).toEqual([{ o: "set", at: { s: "a", k: 0 }, v: 9, was: 5 }]);
  });

  it("slice moves the items into a seq of its own that drops with the frame", () => {
    const t = new Tracer(defs);
    const a = t.seq("a", [5, 3, 9]);
    t.begin();
    t.enter(0, {});
    t.at(1, {});
    const left = a.slice(0, 2);
    t.exit(0);
    t.finish();
    const ops = t.steps[1].ops;
    expect(ops[0]).toEqual({ o: "new", s: "a/1", shape: "seq", from: { s: "a", k: 0 } });
    expect(ops.filter((o) => o.o === "ins").map((o) => (o.o === "ins" ? o.item.id : null))).toEqual(["a:0", "a:1"]);
    const a0 = t.store.struct("a");
    expect(a0.shape === "seq" && a0.items.map((i) => i.id)).toEqual(["a~1", "a~2", "a:2"]);
    expect(t.store.structs["a/1"]).toBeUndefined();
    expect(() => left[0]).toThrow("used after the frame that sliced it exited");
  });

  it("merge sort: each slice says where it was cut", () => {
    const s = new Session(transform("merge", MERGE));
    const t = s.run("mergeSort", [s.seq("a", [3, 1, 2])]);
    const made = t.steps.flatMap((st) => st.ops).flatMap((o) => (o.o === "new" && o.shape === "seq" ? [[o.s, o.from]] : []));
    expect(made).toEqual([
      ["a/1", { s: "a", k: 0 }],
      ["a/2", { s: "a", k: 1 }],
      ["a/3", { s: "a", k: 0 }],
      ["a/4", { s: "a", k: 2 }],
    ]);
    const p = new Player(t);
    p.seek(t.steps.findIndex((st) => st.ops.some((o) => o.o === "new" && o.s === "a/4")) + 1);
    const st = p.store.struct("a/4");
    expect(st.shape === "seq" && st.from).toEqual({ s: "a", k: 2 });
  });

  it("growing a seq is loud", () => {
    const t = new Tracer(defs);
    const a = t.seq("a", [1]);
    t.begin();
    t.enter(0, {});
    t.at(1, {});
    // push is traced; a write past the end by index is not
    expect(() => {
      a[1] = 2;
    }).toThrow("not in spike 1");
  });
});

describe("tracer: frames and spans", () => {
  it("locals land on the step that changed them", () => {
    const t = new Tracer(defs);
    t.begin();
    t.enter(0, {});
    t.at(1, {});
    const i = 4;
    t.at(2, { i });
    t.exit(0);
    t.finish();
    expect(t.steps[1].ops).toEqual([{ o: "set", at: { s: "frame0", k: "i" }, v: 4 }]);
    expect(t.steps[3].ops).toEqual([{ o: "drop", s: "frame0", was: { shape: "vars", vals: { i: 4 } } }]);
  });

  it("a statement interrupted by a call is reopened after it", () => {
    const t = new Tracer(defs);
    t.begin();
    t.enter(0, {});
    t.at(5, {});
    t.enter(1, {});
    t.at(6, {});
    t.exit(1);
    t.at(7, { p: 1 });
    t.exit(0);
    t.finish();
    expect(t.steps.map((s) => [s.kind, s.at, s.span])).toEqual([
      ["enter", 100, 0],
      ["stmt", 5, 0],
      ["enter", 101, 1],
      ["stmt", 6, 1],
      ["exit", 101, 1],
      ["stmt", 5, 0],
      ["stmt", 7, 0],
      ["exit", 100, 0],
    ]);
    expect(t.steps[5].ops).toEqual([{ o: "set", at: { s: "frame0", k: "p" }, v: 1 }]);
    expect(t.spans.map((s) => s.parent)).toEqual([null, 0]);
  });

  it("an empty reopened step is dropped", () => {
    const t = new Tracer(defs);
    t.begin();
    t.enter(0, {});
    t.at(5, {});
    t.enter(1, {});
    t.exit(1);
    t.at(7, {});
    t.exit(0);
    t.finish();
    expect(t.steps.map((s) => [s.kind, s.at])).toEqual([
      ["enter", 100],
      ["stmt", 5],
      ["enter", 101],
      ["exit", 101],
      ["stmt", 7],
      ["exit", 100],
    ]);
  });

  it("ticks never go backwards and exit steps get their own", () => {
    const t = new Tracer(defs);
    t.begin();
    t.enter(0, {});
    t.at(5, {});
    t.exit(0);
    t.finish();
    const ts = t.steps.map((s) => s.t);
    expect(ts).toEqual([...ts].sort((x, y) => x - y));
    expect(new Set(ts).size).toBe(ts.length);
  });

  it("a test records its result", () => {
    const t = new Tracer(defs);
    const a = t.seq("a", [1, 2]);
    t.begin();
    t.enter(0, {});
    const r = t.test(t.at(1, {}), a[0] < a[1]);
    t.exit(0);
    t.finish();
    expect(r).toBe(true);
    expect(t.steps[1]).toMatchObject({ kind: "test", result: true, reads: [{ s: "a", k: 0 }, { s: "a", k: 1 }] });
  });
});

describe("tracer: nodes", () => {
  class Node {
    next: Node | null = null;
    constructor(public key: number) {}
  }

  it("a new node is an add, a link is a set of a ref", () => {
    const t = new Tracer(defs, { audit: true });
    const head = t.new(Node, [1]) as Node;
    t.begin();
    t.enter(0, { head });
    t.at(1, { head });
    const n = t.new(Node, [2]) as Node;
    t.at(2, { head, n });
    head.next = n;
    t.exit(0);
    t.finish();
    // the step that made the node also gets the local that now points at it
    expect(t.steps[1].ops).toEqual([
      { o: "add", at: { s: "nodes", k: "n2" }, cls: "Node", v: { next: null, key: 2 } },
      { o: "set", at: { s: "frame0", k: "n" }, v: { $ref: { s: "nodes", k: "n2" } } },
    ]);
    expect(t.steps[2].ops).toContainEqual({
      o: "set",
      at: { s: "nodes", k: "n1", f: "next" },
      v: { $ref: { s: "nodes", k: "n2" } },
      was: null,
    });
    expect(t.spans[0].scope).toEqual([{ s: "nodes", k: "n1" }]);
    expect(t.audits.length).toBe(t.steps.length);
    expect(head.next).toBe(n);
  });

  it("rewriting the same ref is a write with no op", () => {
    const t = new Tracer(defs);
    const head = t.new(Node, [1]) as Node;
    t.begin();
    t.enter(0, {});
    t.at(1, {});
    head.next = head.next;
    t.exit(0);
    t.finish();
    expect(t.steps[1].writes).toEqual([{ s: "nodes", k: "n1", f: "next" }]);
    expect(t.steps[1].ops).toEqual([]);
  });
});

describe("tracer: annotations", () => {
  let warn: MockInstance<typeof console.warn>;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    warn.mockRestore();
  });

  it("a thunk throwing ReferenceError warns once per (def, annotation), not per step or instance", () => {
    const t = new Tracer(defs);
    t.begin();
    const early = () => {
      throw new ReferenceError("i is not defined");
    };
    for (let n = 0; n < 2; n++) {
      t.enter(0, {});
      t.anno([{ name: "smaller", kind: "region", get: early }]);
      t.at(1, {});
      t.at(2, {});
      t.at(3, {});
      t.exit(0);
    }
    t.finish();
    expect(warn).toHaveBeenCalledTimes(1);
    const msg = String(warn.mock.calls[0][0]);
    expect(msg).toContain("outer");
    expect(msg).toContain("smaller");
    expect(msg).toContain("i is not defined");
  });

  it("two annotations on one def each warn once", () => {
    const t = new Tracer(defs);
    t.begin();
    const early = () => {
      throw new ReferenceError("i is not defined");
    };
    for (let n = 0; n < 2; n++) {
      t.enter(0, {});
      t.anno([
        { name: "smaller", kind: "region", get: early },
        { name: "larger", kind: "region", get: early },
      ]);
      t.at(1, {});
      t.at(2, {});
      t.exit(0);
    }
    t.finish();
    expect(warn).toHaveBeenCalledTimes(2);
    const msgs = warn.mock.calls.map((c) => String(c[0]));
    expect(msgs.filter((m) => m.includes("annotation smaller"))).toHaveLength(1);
    expect(msgs.filter((m) => m.includes("annotation larger"))).toHaveLength(1);
  });

  it("a thunk throwing anything but ReferenceError is rethrown, not warned", () => {
    // own tracer: the throw escapes mid-step and leaves it unusable
    const t = new Tracer(defs);
    t.begin();
    t.enter(0, {});
    t.anno([
      {
        name: "smaller",
        kind: "region",
        get: () => {
          throw new TypeError("boom");
        },
      },
    ]);
    expect(() => {
      t.at(1, {});
      t.at(2, {});
      t.exit(0);
    }).toThrow("boom");
    expect(warn).not.toHaveBeenCalled();
  });

  it("a region is re-evaluated as its locals move, and is absent before they exist", () => {
    const t = new Tracer(defs);
    const a = t.seq("a", [1, 2, 3]);
    t.begin();
    t.enter(0, {});
    let ready = false;
    let i = 0;
    t.anno([
      {
        name: "smaller",
        kind: "region",
        get: () => {
          if (!ready) throw new ReferenceError("i");
          return t.range(a, 0, i, false);
        },
      },
    ]);
    t.at(1, {});
    ready = true;
    t.at(2, {});
    i = 2;
    t.exit(0);
    t.finish();
    const sets = t.steps.flatMap((s) => s.ops).filter((o) => o.o === "set" && o.at.s === "anno:0");
    expect(sets).toEqual([
      { o: "set", at: { s: "anno:0", k: "smaller" }, v: { $range: { s: "a", from: 0, to: 0 } } },
      { o: "set", at: { s: "anno:0", k: "smaller" }, v: { $range: { s: "a", from: 0, to: 2 } }, was: { $range: { s: "a", from: 0, to: 0 } } },
    ]);
    expect(t.steps.every((s) => s.reads.length === 0)).toBe(true);
  });

  it("an annotation is not read until the frame holds every local it needs", () => {
    const t = new Tracer(defs);
    const a = t.seq("a", [1, 2, 3]);
    t.begin();
    t.enter(0, {});
    const get = vi.fn(() => t.range(a, 0, 1, false));
    t.anno([{ name: "smaller", kind: "region", get, needs: ["i", "n"] }]);
    t.at(1, {});
    t.at(2, {});
    t.at(3, { i: 0 });
    expect(get).not.toHaveBeenCalled();
    t.at(4, { i: 0, n: undefined }); // declared but unset still counts
    expect(get).toHaveBeenCalledTimes(1);
    t.exit(0);
    t.finish();
    const home = t.steps.filter((s) => s.ops.some((o) => o.o === "set" && o.at.k === "smaller"));
    expect(home.map((s) => s.at)).toEqual([3]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("a typo in a directive still warns", () => {
    const s = new Session(transform("quicksort", QUICKSORT.replace("a[lo..i)", "a[lo..ii)")));
    s.run("quicksort", [s.seq("a", [3, 1, 2])]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("ii is not defined");
  });

  it("a caller's annotation moved by its callee lands on the caller's reopened step", () => {
    const t = new Tracer(defs);
    const a = t.seq("a", [1, 2]);
    t.begin();
    t.enter(0, {});
    t.anno([{ name: "first", kind: "region", get: () => a[0] }]);
    t.at(5, {});
    t.enter(1, {});
    t.at(6, {});
    a[0] = 9;
    t.exit(1);
    t.at(7, {});
    t.exit(0);
    t.finish();
    const moved = { o: "set", at: { s: "anno:0", k: "first" }, v: 9, was: 1 };
    const home = t.steps.filter((s) => s.ops.some((o) => JSON.stringify(o) === JSON.stringify(moved)));
    expect(home.map((s) => [s.kind, s.at, s.span])).toEqual([["stmt", 5, 0]]);
  });
  const sortTrace = (name: string, source: string, action: string, values: number[]): Trace => {
    const s = new Session(transform(name, source));
    return s.run(action, [s.seq("a", values)]);
  };
  const roleSets = (t: Trace, span: number, name: string): Extract<Op, { o: "set" }>[] =>
    t.steps.flatMap((st) => st.ops).flatMap((o) => (o.o === "set" && o.at.s === `anno:${span}` && o.at.k === name ? [o] : []));

  it("quicksort: pivot is one item for the whole partition frame, and ends in slot i", () => {
    const t = sortTrace("quicksort", QUICKSORT, "quicksort", [5, 2, 8, 2, 6, 1]);
    const parts = t.spans.filter((sp) => t.source.spans[sp.def].name === "partition");
    expect(parts.length).toBeGreaterThan(1);
    let carried = 0;
    for (const sp of parts) {
      const sets = roleSets(t, sp.id, "pivot");
      expect(sets).toHaveLength(1);
      const id = (sets[0].v as { $item: string }).$item;
      // just before the frame drops, after the final swap
      const p = new Player(t);
      p.seek(t.steps.findIndex((st) => st.kind === "exit" && st.span === sp.id));
      const i = p.store.get({ s: sp.frame, k: "i" });
      expect(p.store.locate(id)).toEqual({ s: "a", k: i });
      if (i !== p.store.get({ s: sp.frame, k: "hi" })) carried++;
    }
    expect(carried).toBeGreaterThan(0);
  });

  it("a role rebinds when its slot expression moves, not when its item does", () => {
    const SEL = [
      "/** @action */",
      "export function sel(a: number[], m = 0): void {",
      "  // @role min = a[m]",
      "  for (let j = 1; j < a.length; j++) {",
      "    if (a[j] < a[m]) m = j",
      "  }",
      "  [a[0], a[m]] = [a[m], a[0]]",
      "}",
    ].join("\n");
    const t = sortTrace("sel", SEL, "sel", [3, 1, 2]);
    expect(roleSets(t, 0, "min").map((o) => o.v)).toEqual([{ $item: "a:0" }, { $item: "a:1" }]);
    const swap = t.steps.find((st) => st.ops.some((o) => o.o === "swap"));
    expect(swap?.ops.some((o) => "at" in o && o.at.s === "anno:0")).toBe(false);
    const p = new Player(t);
    p.seek(t.steps.length - 1);
    expect(p.store.item({ s: "a", k: 0 }).id).toBe("a:1");
    expect(p.store.get({ s: "anno:0", k: "min" })).toEqual({ $item: "a:1" });
  });

  it("a role whose slot is out of range is absent and binds nothing", () => {
    const t = new Tracer(defs);
    const a = t.seq("a", [1, 2]);
    t.begin();
    t.enter(0, {});
    let k = 5;
    t.anno([{ name: "r", kind: "role", get: () => t.slot(a, k) }]);
    t.at(1, {});
    k = 1;
    t.at(2, {});
    t.exit(0);
    t.finish();
    const sets = t.steps.flatMap((s) => s.ops).filter((o) => o.o === "set" && o.at.s === "anno:0");
    expect(sets).toEqual([{ o: "set", at: { s: "anno:0", k: "r" }, v: { $item: "a:1" } }]);
  });

  // the ops on a role called `next` over a seq q, per step
  const nextOps = (t: Tracer): Op[][] => t.steps.map((s) => s.ops.filter((o) => "at" in o && o.at.s === "anno:0"));
  const NEXT = { s: "anno:0", k: "next" };

  it("a role whose item has left the store takes what its slot holds now", () => {
    const t = new Tracer(defs);
    const q = t.seq("q", [] as number[]);
    t.begin();
    t.enter(0, {});
    t.anno([{ name: "next", kind: "role", get: () => t.slot(q, 0) }]);
    for (const [r, fn] of [() => q.push(1), () => q.pop(), () => q.push(2), () => {}].entries()) {
      t.at(r + 1, {});
      fn();
    }
    t.exit(0);
    t.finish();
    expect(nextOps(t)).toEqual([
      [],
      [{ o: "set", at: NEXT, v: { $item: "q:0" } }],
      [{ o: "set", at: NEXT, was: { $item: "q:0" } }], // out of range: absent
      [{ o: "set", at: NEXT, v: { $item: "q:1" } }],
      [],
      [],
    ]);
  });

  it("a role whose item is overwritten takes the one that came in, in the same step", () => {
    const t = new Tracer(defs);
    const q = t.seq("q", [1, 2]);
    t.begin();
    t.enter(0, {});
    t.anno([{ name: "next", kind: "role", get: () => t.slot(q, 0) }]);
    t.at(1, {});
    t.at(2, {});
    q[0] = xe(t, q, 1);
    t.exit(0);
    t.finish();
    expect(nextOps(t)[2]).toEqual([{ o: "set", at: NEXT, v: { $item: "q:1" }, was: { $item: "q:0" } }]);
  });

  it("a role follows its item to another slot while its slot expression holds still", () => {
    const t = new Tracer(defs);
    const q = t.seq("q", [1, 2]);
    t.begin();
    t.enter(0, {});
    t.anno([{ name: "next", kind: "role", get: () => t.slot(q, 0) }]);
    t.at(1, {});
    [q[0], q[1]] = [xe(t, q, 1), xe(t, q, 0)];
    t.at(2, {});
    q.push(3);
    t.at(3, {});
    expect(t.store.get(NEXT)).toEqual({ $item: "q:0" });
    expect(t.store.locate("q:0")).toEqual({ s: "q", k: 1 });
    t.exit(0);
    t.finish();
    expect(nextOps(t).flat()).toEqual([{ o: "set", at: NEXT, v: { $item: "q:0" } }]);
  });

  it("a role stays with its item while a local holds it, and lets go when the local does", () => {
    const t = new Tracer(defs);
    const q = t.seq("q", [1, 2]);
    t.begin();
    t.enter(0, {});
    t.anno([{ name: "next", kind: "role", get: () => t.slot(q, 0) }]);
    t.at(1, {});
    let top = t.bind("top", xe(t, q, 0)) as number;
    t.at(2, { top });
    q[0] = xe(t, q, 1);
    t.at(3, { top });
    expect(t.store.heldBy({ s: "frame0", k: "top" })?.id).toBe("q:0");
    expect(t.store.get(NEXT)).toEqual({ $item: "q:0" });
    top = t.bind("top", t.xn(9)) as number;
    t.at(4, { top });
    expect(t.store.get(NEXT)).toEqual({ $item: "q:1" });
    t.exit(0);
    t.finish();
    expect(nextOps(t).map((o) => o.length)).toEqual([1, 0, 0, 1, 0, 0]);
  });
});

describe("tracer: a seq that grows and shrinks", () => {
  it("push is an ins with a fresh id, counted per seq", () => {
    const t = new Tracer(defs);
    const a = t.seq("a", [5]);
    t.begin();
    t.enter(0, {});
    t.at(1, {});
    expect(a.push(7, 9)).toBe(3);
    t.exit(0);
    t.finish();
    expect(t.steps[1].ops).toEqual([
      { o: "ins", at: { s: "a", k: 1 }, item: { id: "a:1", v: 7 } },
      { o: "ins", at: { s: "a", k: 2 }, item: { id: "a:2", v: 9 } },
    ]);
    expect(t.steps[1].writes).toEqual([{ s: "a", k: 1 }, { s: "a", k: 2 }]);
    expect(t.real()).toEqual({ a: [5, 7, 9] });
  });

  it("pop is a del of the last item, and its id is not reused", () => {
    const t = new Tracer(defs);
    const a = t.seq("a", [5, 3]);
    t.begin();
    t.enter(0, {});
    t.at(1, {});
    expect(a.pop()).toBe(3);
    t.at(2, {});
    a.push(8);
    t.exit(0);
    t.finish();
    expect(t.steps[1].ops).toEqual([{ o: "del", at: { s: "a", k: 1 }, was: { id: "a:1", v: 3 } }]);
    expect(t.steps[2].ops).toEqual([{ o: "ins", at: { s: "a", k: 1 }, item: { id: "a:2", v: 8 } }]);
    expect(t.real()).toEqual({ a: [5, 8] });
  });

  it("pop of an empty seq is undefined and no op", () => {
    const t = new Tracer(defs);
    const a = t.seq("a", [] as number[]);
    t.begin();
    t.enter(0, {});
    t.at(1, {});
    expect(a.pop()).toBeUndefined();
    t.exit(0);
    t.finish();
    expect(t.steps[1].ops).toEqual([]);
  });

  it("an item a local still holds is lifted into that local before its slot is popped", () => {
    const t = new Tracer(defs);
    const a = t.seq("a", [5, 3]);
    t.begin();
    t.enter(0, {});
    t.at(1, {});
    const top = t.bind("top", xe(t, a, 1)) as number;
    t.at(2, { top });
    a.pop();
    t.exit(0);
    t.finish();
    expect(t.steps[2].ops).toEqual([
      { o: "move", from: { s: "a", k: 1 }, to: { s: "frame0", k: "top" }, echo: { id: "a~1", v: 3, echo: true } },
      { o: "del", at: { s: "a", k: 1 }, was: { id: "a~1", v: 3, echo: true } },
    ]);
  });

  it("a plain object is a record: the item's value, compared by its fields", () => {
    const t = new Tracer(defs);
    const a = t.seq("a", [{ v: "x", d: 2 }, { v: "y", d: 1 }]);
    expect(t.store.item({ s: "a", k: 0 })).toEqual({ id: "a:0", v: { $rec: { v: "x", d: 2 } } });
    t.begin();
    t.enter(0, {});
    t.at(1, {});
    [a[0], a[1]] = [t.xe(a, 1) as (typeof a)[0], t.xe(a, 0) as (typeof a)[0]];
    t.exit(0);
    t.finish();
    expect(t.steps[1].ops).toEqual([{ o: "swap", a: { s: "a", k: 0 }, b: { s: "a", k: 1 } }]);
    expect(t.real()).toEqual({ a: [{ $rec: { v: "y", d: 1 } }, { $rec: { v: "x", d: 2 } }] });
    expect(t.encode(new Date(0))).toEqual({ $opaque: "object" });
  });

  it("a record on a cycle: the way back is opaque, and the outer record stays a record", () => {
    const t = new Tracer(defs);
    const n: Record<string, unknown> = { d: 1 };
    n.parent = n;
    expect(t.encode(n)).toEqual({ $rec: { d: 1, parent: { $opaque: "object" } } });
    const a: Record<string, unknown> = { d: 1 };
    a.b = { up: a, d: 2 };
    expect(t.encode(a)).toEqual({ $rec: { d: 1, b: { $rec: { up: { $opaque: "object" }, d: 2 } } } });
  });

  it("a record reached twice without a cycle is encoded in full both times", () => {
    const t = new Tracer(defs);
    const leaf = { d: 3 };
    const full = { $rec: { d: 3 } };
    expect(t.encode({ x: leaf, y: leaf, z: { x: leaf } })).toEqual({ $rec: { x: full, y: full, z: { $rec: { x: full } } } });
    // a field that throws does not leave the record on the path
    let bad = true;
    const r = { get d() { if (bad) throw new Error("getter"); return 1; } };
    expect(() => t.encode(r)).toThrow("getter");
    bad = false;
    expect(t.encode(r)).toEqual({ $rec: { d: 1 } });
  });

  it("make turns an empty array into a seq named after its local, and a taken name gets a number", () => {
    const t = new Tracer(defs);
    t.begin();
    t.enter(0, {});
    t.at(1, {});
    const q = t.make("q", []) as number[];
    const q2 = t.make("q", []) as number[];
    q.push(4);
    q2.push(6);
    t.exit(0);
    t.finish();
    expect(t.steps[1].ops).toEqual([
      { o: "new", s: "q", shape: "seq" },
      { o: "new", s: "q#2", shape: "seq" },
      { o: "ins", at: { s: "q", k: 0 }, item: { id: "q:0", v: 4 } },
      { o: "ins", at: { s: "q#2", k: 0 }, item: { id: "q#2:0", v: 6 } },
    ]);
    expect(t.encode(q)).toEqual({ $ref: { s: "q" } });
    // it outlives the frame that made it
    expect(t.store.structs.q).toBeDefined();
    expect(() => t.make("d", new Date(0))).toThrow(/can't track d/);
  });

  it("make treats an id the tracer keeps for itself as taken", () => {
    const t = new Tracer(defs);
    t.begin();
    t.enter(0, {});
    t.at(1, {});
    for (const name of ["nodes", "frame1", "frame12"]) {
      expect(t.encode(t.make(name, []))).toEqual({ $ref: { s: `${name}#2` } });
      expect(t.encode(t.make(name, new Map()))).toEqual({ $ref: { s: `${name}#3` } });
    }
    // a suffix would still start with anno:
    expect(() => t.make("anno:0", [])).toThrow("tracer: anno:0 is an id the tracer keeps for itself");
    // only the whole name counts
    for (const name of ["node", "frame", "frames1", "frame1x", "anno"]) {
      expect(t.encode(t.make(name, []))).toEqual({ $ref: { s: name } });
    }
  });

  it("a seq or a graph handed in under a kept id is loud", () => {
    const t = new Tracer(defs);
    for (const name of ["nodes", "frame0", "anno:3"]) {
      expect(() => t.seq(name, [1])).toThrow(`tracer: ${name} is an id the tracer keeps for itself`);
      expect(() => t.graph(name, TINY)).toThrow(`tracer: ${name} is an id the tracer keeps for itself`);
    }
    expect(t.store.structs).toEqual({});
  });

  it("make outside a step is loud", () => {
    const t = new Tracer(defs);
    expect(() => t.make("q", [])).toThrow(/q was made outside a step/);
  });
});

const TINY: GraphData = {
  vertices: { A: { x: 0, y: 0 }, B: { x: 1, y: 0 }, C: { x: 0, y: 1 } },
  edges: [
    { from: "A", to: "B", w: 4 },
    { from: "A", to: "C", w: 2 },
  ],
};

describe("tracer: keyed", () => {
  it("a map: set, overwrite, read, remove", () => {
    const t = new Tracer(defs);
    t.begin();
    t.enter(0, {});
    t.at(1, {});
    const m = t.make("m", new Map<string, number>()) as Map<string, number>;
    m.set("a", 1).set("a", 2).set("b", 5);
    m.set("b", 5);
    t.at(2, {});
    expect(m.get("a")).toBe(2);
    expect(m.has("z")).toBe(false);
    t.at(3, {});
    expect(m.delete("b")).toBe(true);
    expect(m.delete("b")).toBe(false);
    t.exit(0);
    t.finish();
    expect(t.steps[1].ops).toEqual([
      { o: "new", s: "m", shape: "keyed" },
      { o: "set", at: { s: "m", k: "a" }, v: 1 },
      { o: "set", at: { s: "m", k: "a" }, v: 2, was: 1 },
      { o: "set", at: { s: "m", k: "b" }, v: 5 },
    ]);
    expect(t.steps[1].writes).toEqual([{ s: "m", k: "a" }, { s: "m", k: "b" }]);
    expect(t.steps[2].reads).toEqual([{ s: "m", k: "a" }, { s: "m", k: "z" }]);
    expect(t.steps[2].ops).toEqual([]);
    expect(t.steps[3].ops).toEqual([{ o: "set", at: { s: "m", k: "b" }, was: 5 }]);
    expect(t.real()).toEqual({ m: { a: 2 } });
    expect(m.size).toBe(1);
    expect([...m]).toEqual([["a", 2]]);
    expect(t.encode(m)).toEqual({ $ref: { s: "m" } });
  });

  it("a set: a member maps to true, added once", () => {
    const t = new Tracer(defs);
    t.begin();
    t.enter(0, {});
    t.at(1, {});
    const s = t.make("seen", new Set<string>()) as Set<string>;
    s.add("A").add("A");
    expect(s.has("A")).toBe(true);
    t.exit(0);
    t.finish();
    expect(t.steps[1].ops).toEqual([
      { o: "new", s: "seen", shape: "keyed" },
      { o: "set", at: { s: "seen", k: "A" }, v: true },
    ]);
    expect(t.real()).toEqual({ seen: { A: true } });
    expect([...s]).toEqual(["A"]);
  });

  it("starts with what the constructor was given, and throws on a key it can't address or on clear", () => {
    const t = new Tracer(defs);
    t.begin();
    t.enter(0, {});
    t.at(1, {});
    const m = t.make("m", new Map<unknown, number>([["a", 1]])) as Map<unknown, number>;
    expect(t.steps.length).toBe(1);
    expect(() => m.set({}, 1)).toThrow(/string or number keys/);
    expect(() => m.clear()).toThrow(/clear on keyed m/);
    // neither reached the real map
    expect(m.size).toBe(1);
    t.exit(0);
    t.finish();
    expect(t.steps[1].ops.slice(0, 2)).toEqual([
      { o: "new", s: "m", shape: "keyed" },
      { o: "set", at: { s: "m", k: "a" }, v: 1 },
    ]);
  });

  it("a bad key in the constructor throws before anything is made, and a taken name gets a number", () => {
    const t = new Tracer(defs);
    t.begin();
    t.enter(0, {});
    t.at(1, {});
    expect(() => t.make("m", new Set([1, NaN]))).toThrow(/string or number keys/);
    expect(t.store.structs.m).toBeUndefined();
    t.make("m", new Set([1]));
    t.make("m", new Map());
    t.exit(0);
    t.finish();
    expect(t.steps[1].ops).toEqual([
      { o: "new", s: "m", shape: "keyed" },
      { o: "set", at: { s: "m", k: 1 }, v: true },
      { o: "new", s: "m#2", shape: "keyed" },
    ]);
  });

  it("iteration reads each key it yields; size, instanceof and a member it doesn't follow", () => {
    const t = new Tracer(defs);
    t.begin();
    t.enter(0, {});
    t.at(1, {});
    const m = t.make("m", new Map([["a", 1], ["b", 2]])) as Map<string, number>;
    t.at(2, {});
    expect([...m.keys()]).toEqual(["a", "b"]);
    t.at(3, {});
    const seen: unknown[] = [];
    m.forEach((v, k, self) => seen.push([k, v, self === m]));
    expect(seen).toEqual([["a", 1, true], ["b", 2, true]]);
    t.at(4, {});
    expect([...m.values()]).toEqual([1, 2]);
    expect(m.size).toBe(2);
    expect(m instanceof Map).toBe(true);
    expect(m.constructor).toBe(Map);
    expect(() => (m as unknown as { getOrInsert: () => void }).getOrInsert()).toThrow();
    t.exit(0);
    t.finish();
    const ab = [{ s: "m", k: "a" }, { s: "m", k: "b" }];
    expect([t.steps[2].reads, t.steps[3].reads, t.steps[4].reads]).toEqual([ab, ab, ab]);
  });
});

describe("tracer: graph", () => {
  it("is in the store from the start, and each arc pulled is a read of its edge", () => {
    const t = new Tracer(defs);
    const g = t.graph("g", TINY);
    expect(t.store.structs.g).toEqual(graphStruct(TINY));
    expect(t.encode(g)).toEqual({ $ref: { s: "g" } });
    t.begin();
    t.enter(0, { g });
    t.at(1, { g });
    const it = g.out("A")[Symbol.iterator]();
    expect(it.next().value).toEqual({ id: "A-B", to: "B", w: 4 });
    t.at(2, { g });
    expect(it.next().value).toEqual({ id: "A-C", to: "C", w: 2 });
    t.exit(0);
    t.finish();
    expect(t.steps[1].reads).toEqual([{ s: "g", k: "A-B" }]);
    expect(t.steps[2].reads).toEqual([{ s: "g", k: "A-C" }]);
    expect(t.steps.flatMap((s) => s.ops).filter((o) => "at" in o && o.at.s === "g")).toEqual([]);
    expect(t.real()).toEqual({ g: { verts: graphStruct(TINY).verts, edges: graphStruct(TINY).edges } });
    expect(() => g.out("Z")).toThrow(/no vertex Z/);
    expect(() => t.graph("g", TINY)).toThrow(/already exists/);
  });

  it("is frozen, and is not given during an action", () => {
    const t = new Tracer(defs);
    const g = t.graph("g", TINY);
    expect(Object.isFrozen(g)).toBe(true);
    expect([...g.out("A")].every((a) => Object.isFrozen(a))).toBe(true);
    t.begin();
    t.enter(0, {});
    expect(() => t.graph("h", TINY)).toThrow(/during an action/);
  });
});

describe("tracer: each", () => {
  it("a test step per pull, true with the element and false at the end", () => {
    const t = new Tracer(defs);
    t.begin();
    t.enter(0, {});
    const got: number[] = [];
    for (const x of t.each(7, () => ({}), "x", [10, 20], (x) => `take ${x}`)) {
      t.at(8, { x });
      got.push(x);
    }
    t.exit(0);
    t.finish();
    expect(got).toEqual([10, 20]);
    expect(t.steps.map((s) => [s.at, s.kind, s.result, s.note])).toEqual([
      [100, "enter", undefined, undefined],
      [7, "test", true, "take 10"],
      [8, "stmt", undefined, undefined],
      [7, "test", true, "take 20"],
      [8, "stmt", undefined, undefined],
      [7, "test", false, undefined],
      [100, "exit", undefined, undefined],
    ]);
    // the loop name reaches the frame on the header step, diffed in by the body's first marker
    expect(t.steps[1].ops).toEqual([{ o: "set", at: { s: "frame0", k: "x" }, v: 10 }]);
  });

  it("the locals thunk is read at every pull", () => {
    const t = new Tracer(defs);
    t.begin();
    t.enter(0, {});
    let n = 0;
    for (const x of t.each(7, () => ({ n }), "x", [1, 2])) {
      t.at(8, { n, x });
      n += x;
    }
    t.exit(0);
    t.finish();
    const sets = t.steps.flatMap((s) => s.ops).filter((o) => o.o === "set" && o.at.k === "n");
    expect(sets.map((o) => (o.o === "set" ? o.v : null))).toEqual([0, 1, 3]);
  });

  it("over a tracked seq the loop name holds the item", () => {
    const t = new Tracer(defs);
    const a = t.seq("a", [5, 3]);
    const b = t.seq("b", [0, 0]);
    t.begin();
    t.enter(0, {});
    let k = 0;
    for (const x of t.each(7, () => ({}), "x", a)) {
      t.at(8, { x });
      b[k++] = t.xv("x", x) as number;
    }
    t.exit(0);
    t.finish();
    expect(t.steps[1].reads).toEqual([{ s: "a", k: 0 }]);
    expect((t.store.struct("b") as { items: { id: string }[] }).items.map((i) => i.id)).toEqual(["a:0", "a:1"]);
  });

  it("over anything else the loop name holds no item, even one it held before", () => {
    const t = new Tracer(defs);
    const a = t.seq("a", [5, 3]);
    t.begin();
    t.enter(0, {});
    t.at(1, {});
    t.bind("x", xe(t, a, 0));
    for (const x of t.each(7, () => ({}), "x", [5])) {
      t.at(8, { x });
      a[1] = t.xv("x", x) as number;
    }
    t.exit(0);
    t.finish();
    expect((t.store.struct("a") as { items: { id: string }[] }).items.map((i) => i.id)).toEqual(["a:0", "a:1"]);
  });

  it("an early break closes the source iterator", () => {
    const t = new Tracer(defs);
    t.begin();
    t.enter(0, {});
    let closed = false;
    const src = (function* () {
      try {
        yield 1;
        yield 2;
      } finally {
        closed = true;
      }
    })();
    for (const x of t.each(7, () => ({}), "x", src)) {
      t.at(8, { x });
      break;
    }
    t.exit(0);
    t.finish();
    expect(closed).toBe(true);
  });

  it("a body that throws closes the source iterator; one that runs out is not closed again", () => {
    const t = new Tracer(defs);
    t.begin();
    t.enter(0, {});
    let returns = 0;
    const src = (): Iterable<number> => {
      const it = [1, 2][Symbol.iterator]();
      return { [Symbol.iterator]: () => ({ next: () => it.next(), return: () => (returns++, { done: true, value: undefined }) }) };
    };
    expect(() => {
      for (const x of t.each(7, () => ({}), "x", src())) {
        t.at(8, { x });
        throw new Error("body");
      }
    }).toThrow("body");
    expect(returns).toBe(1);
    for (const x of t.each(7, () => ({}), "x", src())) t.at(8, { x });
    expect(returns).toBe(1);
  });

  it("over a seq pushed to and popped in the body, the loop sees the seq as it is at each pull", () => {
    const t = new Tracer(defs);
    const a = t.seq("a", [1, 2]);
    t.begin();
    t.enter(0, {});
    const got: number[] = [];
    for (const x of t.each(7, () => ({}), "x", a)) {
      t.at(8, { x });
      got.push(x);
      if (x === 1) a.push(3);
      if (x === 2) a.pop();
    }
    t.exit(0);
    t.finish();
    expect(got).toEqual([1, 2]);
    expect(t.steps.filter((s) => s.at === 7).map((s) => s.result)).toEqual([true, true, false]);
    expect(t.real()).toEqual({ a: [1, 2] });
  });

  it("over a graph's arcs the loop name is a record, and stays in the frame after the loop", () => {
    const t = new Tracer(defs);
    const g = t.graph("g", TINY);
    t.begin();
    t.enter(0, {});
    for (const e of t.each(7, () => ({}), "e", g.out("A"))) t.at(8, { e });
    t.at(9, {});
    t.exit(0);
    t.finish();
    const sets = t.steps.flatMap((s) => s.ops).filter((o) => o.o === "set" && o.at.k === "e");
    expect(sets.map((o) => (o.o === "set" ? o.v : null))).toEqual([
      { $rec: { w: 4, id: "A-B", to: "B" } },
      { $rec: { w: 2, id: "A-C", to: "C" } },
    ]);
    const exit = t.steps[t.steps.length - 1].ops.find((o) => o.o === "drop" && o.s === "frame0");
    expect(exit).toMatchObject({ was: { vals: { e: { $rec: { id: "A-C" } } } } });
  });
});

describe("tracer: a role on a vertex", () => {
  it("stays a ref to the vertex, and is absent for one that is not there", () => {
    const t = new Tracer(defs);
    const g = t.graph("g", TINY);
    let u = "B";
    t.begin();
    t.enter(0, { g });
    t.anno([{ name: "current", kind: "role", get: () => t.slot(g, u) }]);
    t.at(1, { g });
    u = "C";
    t.at(2, { g });
    u = "Z";
    t.exit(0);
    t.finish();
    const roles = t.steps.flatMap((s) => s.ops).filter((o) => o.o === "set" && o.at.s === "anno:0");
    expect(roles).toEqual([
      { o: "set", at: { s: "anno:0", k: "current" }, v: { $ref: { s: "g", k: "B" } } },
      { o: "set", at: { s: "anno:0", k: "current" }, v: { $ref: { s: "g", k: "C" } }, was: { $ref: { s: "g", k: "B" } } },
    ]);
  });

  it("a role on a key of a keyed is a ref, once the key is there; an inherited name is not a key", () => {
    const t = new Tracer(defs);
    t.begin();
    t.enter(0, {});
    t.at(1, {});
    const m = t.make("m", new Map<string, number>()) as Map<string, number>;
    let k = "toString";
    t.anno([{ name: "r", kind: "role", get: () => t.slot(m, k) }]);
    t.at(2, {});
    k = "a";
    t.at(3, {});
    m.set("a", 1);
    t.at(4, {});
    t.exit(0);
    t.finish();
    const roles = t.steps.flatMap((s) => s.ops).filter((o) => o.o === "set" && o.at.s === "anno:0");
    expect(roles).toEqual([{ o: "set", at: { s: "anno:0", k: "r" }, v: { $ref: { s: "m", k: "a" } } }]);
  });
});

describe("tracer: a session over a map, a set, a graph and a for-of", () => {
  const SRC = [
    "type Arc = { id: string; to: string; w: number }",
    "/** @action */",
    "export function walk(g: { out(u: string): Iterable<Arc> }, u: string): number {",
    "  const seen = new Set<string>()",
    "  const best = new Map<string, number>()",
    "  let t = 0",
    "  for (const e of g.out(u)) {",
    "    seen.add(e.to)",
    "    best.set(e.to, e.w)",
    "    t += e.w",
    "  }",
    '  best.delete("B")',
    "  return t",
    "}",
  ].join("\n");

  it("runs to the end and steps back to init", () => {
    const s = new Session(transform("walk", SRC));
    const t = s.run("walk", [s.graph("g", TINY), "A"]);
    expect(s.returned).toBe(6);
    expect(t.init.g).toEqual(graphStruct(TINY));
    const p = new Player(t);
    while (p.next());
    expect(project(p.store.snapshot(), (n) => n.startsWith("frame") || n.startsWith("anno:"))).toEqual(s.real());
    expect(s.real()).toMatchObject({ seen: { B: true, C: true }, best: { C: 2 } });
    while (p.prev());
    expect(p.store.snapshot()).toEqual(t.init);
  });
});
