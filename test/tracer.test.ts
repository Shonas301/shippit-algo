import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import type { Op, SpanDef, Trace } from "../src/contract";
import { Player } from "../src/player";
import { Session } from "../src/session";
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
    expect(() => a.push(2)).toThrow("not in spike 1");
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

  it("make outside a step is loud", () => {
    const t = new Tracer(defs);
    expect(() => t.make("q", [])).toThrow(/q was made outside a step/);
  });
});
