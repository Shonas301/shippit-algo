import { describe, expect, it } from "vitest";
import type { Snapshot, Trace } from "../src/contract";
import { Player } from "../src/player";
import { Session } from "../src/session";
import { transform } from "../src/transform";
import { codeMarks, layoutTree, nextStop, prevStop, scene, stops, type Scene } from "../demo/scene";
import { AVL, INSERTION, MERGE, QUICKSORT } from "./cases";

function sortTrace(source: string, action: string, values: number[]): Trace {
  const s = new Session(transform(action, source));
  return s.run(action, [s.seq("a", values)]);
}

// every position's scene, in order
function scenes(trace: Trace): Scene[] {
  const p = new Player(trace);
  const out = [scene(p.store.snapshot(), trace, null)];
  while (p.next()) out.push(scene(p.store.snapshot(), trace, trace.steps[p.pos - 1]));
  return out;
}

function avlTraces(keys: number[]): Trace[] {
  const s = new Session(transform("avl", AVL));
  const tree = s.create("Tree");
  return keys.map((k) => s.run("insert", [tree, k]));
}

describe("seq rows", () => {
  it("insertion sort: an echo in the row and the key held above the slot it left, out of the row", () => {
    const all = scenes(sortTrace(INSERTION, "insertionSort", [3, 1, 2]));
    const sc = all.find((x) => x.held.length);
    expect(sc).toBeDefined();
    const [h] = sc!.held;
    const a = sc!.rows.find((r) => r.s === "a")!;
    expect(h.name).toBe("key");
    expect(a.slots.some((x) => x.id === h.id)).toBe(false);
    const echo = a.slots.find((x) => x.echo)!;
    expect(echo).toBeDefined();
    // the first shift fills the slot the key left, so the echo is one to the left
    expect(h.over).toEqual({ s: "a", k: 1 });
    expect(echo.k).toBe(0);
    expect(sc!.stack[0].locals.find((l) => l.name === "key")?.held).toBe(true);
    // the end has neither
    const end = all[all.length - 1];
    expect(end.held).toEqual([]);
    expect(end.rows[0].slots.some((x) => x.echo)).toBe(false);
  });

  it("a local called toString is not held because another one is", () => {
    const t = sortTrace(QUICKSORT, "quicksort", [1]);
    const snap: Snapshot = {
      a: { shape: "seq", items: [{ id: "a~1", v: 1, echo: true }] },
      frame0: { shape: "vars", vals: { key: 1, toString: 2 }, held: { key: { id: "a:0", v: 1, from: { s: "a", k: 0 } } } },
    };
    expect(scene(snap, t, null).stack[0].locals.map((l) => [l.name, l.held])).toEqual([["key", true], ["toString", false]]);
  });

  it("read and written slots follow the current step", () => {
    const t = sortTrace(QUICKSORT, "quicksort", [5, 2, 8, 2]);
    const all = scenes(t);
    const i = t.steps.findIndex((s) => s.ops.some((o) => o.o === "swap"));
    const a = all[i + 1].rows[0];
    expect(a.slots.filter((x) => x.written).length).toBe(2);
    const j = t.steps.findIndex((s) => s.kind === "test" && s.reads.length === 1 && !s.ops.length);
    const b = all[j + 1].rows[0];
    expect(b.slots.filter((x) => x.read).map((x) => x.k)).toEqual([t.steps[j].reads[0].k]);
    expect(b.slots.some((x) => x.written)).toBe(false);
  });

  it("merge sort: slices are rows under `a`, labelled by their locals, at their origin", () => {
    const all = scenes(sortTrace(MERGE, "mergeSort", [5, 2, 8, 2]));
    const sc = all.find((x) => x.rows.length === 3)!;
    expect(sc).toBeDefined();
    const [a, left, right] = sc.rows;
    expect(a.s).toBe("a");
    expect(a.label).toBe("a");
    expect([left.label, right.label]).toEqual(["left", "right"]);
    expect([left.parent, right.parent]).toEqual(["a", "a"]);
    expect([left.depth, right.depth]).toEqual([1, 1]);
    expect([left.origin, right.origin]).toEqual([0, 1]);
    // the items left `a` for the slices
    for (const sl of [...left.slots, ...right.slots]) expect(a.slots.some((x) => x.id === sl.id)).toBe(false);
    expect(all[all.length - 1].rows.map((r) => r.s)).toEqual(["a"]);
  });
});

describe("annotations", () => {
  it("quicksort: pivot role and smaller region from partition, active from the caller", () => {
    const sc = scenes(sortTrace(QUICKSORT, "quicksort", [5, 2, 8, 2])).find((x) => x.regions.some((r) => r.name === "smaller"))!;
    expect(sc).toBeDefined();
    expect(sc.roles).toEqual([{ name: "pivot", id: "a:3", s: "a", k: 3, held: false, live: true }]);
    const active = sc.regions.find((r) => r.name === "active")!;
    expect(active).toMatchObject({ s: "a", from: 0, to: 4, live: false });
    expect(sc.regions.find((r) => r.name === "smaller")).toMatchObject({ s: "a", from: 0, live: true });
    expect(sc.stack.map((f) => f.name)).toEqual(["quicksort", "partition"]);
    expect(sc.stack[1].current).toBe(true);
    expect(sc.stack[0].locals.find((l) => l.name === "a")?.text).toBe("→ a");
  });

  it("quicksort: the pivot role follows its item through the final swap", () => {
    const t = sortTrace(QUICKSORT, "quicksort", [5, 2, 8, 2, 6, 1]);
    const all = scenes(t);
    const i = t.steps.findIndex((s) => s.note?.startsWith("pivot to its final slot"));
    expect(all[i].roles).toEqual([{ name: "pivot", id: "a:5", s: "a", k: 5, held: false, live: true }]);
    expect(all[i + 1].roles).toEqual([{ name: "pivot", id: "a:5", s: "a", k: 0, held: false, live: true }]);
    expect(all[i + 1].rows[0].slots[0].id).toBe("a:5");
  });

  it("a role on an item held by a local sits on the held item", () => {
    const INS = [
      "/** @action */",
      "export function ins(a: number[], i = 1): void {",
      "  // @role cur = a[i]",
      "  for (; i < a.length; i++) {",
      "    const key = a[i]",
      "    let j = i - 1",
      "    while (j >= 0 && a[j] > key) {",
      "      a[j + 1] = a[j]",
      "      j-- // @fold",
      "    }",
      "    a[j + 1] = key",
      "  }",
      "}",
    ].join("\n");
    const all = scenes(sortTrace(INS, "ins", [3, 1, 2]));
    const sc = all.find((x) => x.held.length)!;
    expect(sc).toBeDefined();
    const [h] = sc.held;
    expect(sc.roles).toEqual([{ name: "cur", id: h.id, s: h.frame, k: "key", held: true, live: true }]);
  });
});

describe("tree", () => {
  it("lays out a settled avl by in-order index and depth", () => {
    const t = avlTraces([10, 20, 30]).pop()!;
    const p = new Player(t);
    p.seek(t.steps.length);
    const tree = scene(p.store.snapshot(), t, null).tree!;
    const at = Object.fromEntries(tree.nodes.map((n) => [n.label, [n.x, n.y, n.detached]]));
    expect(at).toEqual({ "10": [0, 1, false], "20": [1, 0, false], "30": [2, 1, false] });
    expect(tree.roots).toEqual([{ name: "root", to: "n3" }]);
    expect(tree.edges.map((e) => e.key).sort()).toEqual(["n3.left", "n3.right"]);
  });

  it("a node made before anything points at it is detached", () => {
    const t = avlTraces([10, 20, 30]).pop()!;
    const p = new Player(t);
    const i = t.steps.findIndex((s) => s.ops.some((o) => o.o === "add"));
    p.seek(i + 1);
    const tree = scene(p.store.snapshot(), t, t.steps[i]).tree!;
    const n4 = tree.nodes.find((n) => n.id === "n4")!;
    expect(n4.detached).toBe(true);
    expect(n4.written).toBe(true);
    expect(tree.nodes.filter((n) => n.detached).map((n) => n.id)).toEqual(["n4"]);
    expect(n4.x).toBeGreaterThan(Math.max(...tree.nodes.filter((n) => !n.detached).map((n) => n.x)));
  });

  it("mid-rotation: a node with two parents and a detached subtree, every scene of every insert finite", () => {
    const traces = avlTraces([10, 20, 30, 25, 27, 5, 1]);
    let twoParents = 0;
    for (const t of traces) {
      for (const sc of scenes(t)) {
        const tree = sc.tree!;
        expect(new Set(tree.nodes.map((n) => n.id)).size).toBe(tree.nodes.length);
        const into = new Map<string, number>();
        for (const e of tree.edges) into.set(e.to, (into.get(e.to) ?? 0) + 1);
        for (const r of tree.roots) into.set(r.to, (into.get(r.to) ?? 0) + 1);
        if ([...into.values()].some((n) => n > 1)) twoParents++;
      }
    }
    expect(twoParents).toBeGreaterThan(0);

    // the rotate-left of 10 → 20: n2.right cut, then n3.left = n2 while root still names n2
    const t = traces[2];
    const i = t.steps.findIndex((s) => s.writes.some((w) => w.k === "n3" && w.f === "left"));
    const p = new Player(t);
    p.seek(i + 1);
    const sc = scene(p.store.snapshot(), t, t.steps[i]);
    const tree = sc.tree!;
    expect(tree.roots).toEqual([{ name: "root", to: "n2" }]);
    expect(tree.nodes.find((n) => n.id === "n2")!.detached).toBe(false);
    expect(tree.nodes.find((n) => n.id === "n3")!.detached).toBe(true);
    expect(tree.edges.find((e) => e.key === "n3.left")).toMatchObject({ to: "n2", written: true });
    expect(tree.nodes.find((n) => n.id === "n3")!.tags).toContain("y");
    expect(sc.stack.map((f) => f.name)).toEqual(["insert", "insertAt", "rotateLeft"]);
    expect(sc.stack[2].locals).toEqual([
      { name: "x", text: "→ n2", held: false },
      { name: "y", text: "→ n3", held: false },
    ]);
  });

  it("a cycle does not hang", () => {
    const ref = (k: string) => ({ $ref: { s: "nodes", k } });
    const snap: Snapshot = {
      nodes: {
        shape: "nodes",
        els: {
          n1: { cls: "Tree", f: { root: ref("n2") } },
          n2: { cls: "Node", f: { key: 1, left: ref("n3"), right: null, height: 1 } },
          n3: { cls: "Node", f: { key: 2, left: ref("n2"), right: null, height: 1 } },
          n4: { cls: "Node", f: { key: 3, left: ref("n5"), right: null, height: 1 } },
          n5: { cls: "Node", f: { key: 4, left: ref("n4"), right: null, height: 1 } },
        },
      },
    };
    const tree = layoutTree("nodes", snap.nodes as Extract<Snapshot[string], { shape: "nodes" }>, {
      reads: new Set(),
      writes: new Set(),
      fieldWrites: new Set(),
      tags: [],
    });
    expect(tree.nodes).toHaveLength(4);
    expect(tree.edges).toHaveLength(4);
    expect(tree.nodes.filter((n) => n.detached).map((n) => n.id).sort()).toEqual(["n4", "n5"]);
  });
});

describe("stepping", () => {
  it("changes mode stops at the start, on changes and captions, and exactly at the end", () => {
    const t = sortTrace(QUICKSORT, "quicksort", [5, 2, 8, 2]);
    const all = stops(t, true);
    const some = stops(t, false);
    expect(all).toEqual(Array.from({ length: t.steps.length + 1 }, (_, i) => i));
    expect(some[0]).toBe(0);
    expect(some[some.length - 1]).toBe(t.steps.length);
    expect(some.length).toBeLessThan(all.length);
    // a pure frame bookkeeping step (j++) is skipped; a noted test is not
    const j = t.steps.findIndex((s) => !s.note && s.ops.length && s.ops.every((o) => o.o === "set" && o.at.s.startsWith("frame")));
    expect(some).not.toContain(j + 1);
    const n = t.steps.findIndex((s) => s.note);
    expect(some).toContain(n + 1);
    expect(nextStop(some, some[some.length - 1])).toBe(t.steps.length);
    expect(prevStop(some, 0)).toBe(0);
    expect(prevStop(some, nextStop(some, 0))).toBe(0);
  });

  it("player seek lands where next and prev would", () => {
    const t = sortTrace(QUICKSORT, "quicksort", [5, 2, 8, 2]);
    const a = new Player(t);
    const b = new Player(t);
    a.seek(20);
    for (let i = 0; i < 20; i++) b.next();
    expect(a.store.snapshot()).toEqual(b.store.snapshot());
    a.seek(3);
    for (let i = 0; i < 17; i++) b.prev();
    expect(a.store.snapshot()).toEqual(b.store.snapshot());
    a.seek(1e9);
    expect(a.pos).toBe(t.steps.length);
    a.seek(-4);
    expect(a.pos).toBe(0);
  });

  it("enter marks the signature line, a statement its own range inside its function", () => {
    const t = sortTrace(QUICKSORT, "quicksort", [5, 2]);
    const text = t.source.files[0].text;
    const enter = codeMarks(t, t.steps[0]);
    expect(text.slice(...enter.cur!)).toBe(text.slice(enter.fn![0]).split("\n")[0]);
    expect(text.slice(...enter.cur!)).toContain("function quicksort");
    const st = t.steps.find((s) => s.kind === "stmt")!;
    const m = codeMarks(t, st);
    expect(m.fn![0]).toBeLessThanOrEqual(m.cur![0]);
    expect(m.fn![1]).toBeGreaterThanOrEqual(m.cur![1]);
  });
});
