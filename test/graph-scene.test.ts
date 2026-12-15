import { describe, expect, it } from "vitest";
import type { Snapshot, Trace } from "../src/contract";
import { TEACHING } from "../demo/graphs";
import { graphView, type Lens } from "../demo/graph-scene";
import { scene, valText, type Scene } from "../demo/scene";
import { graphStruct } from "../src/graph";
import { Player } from "../src/player";
import { Session } from "../src/session";
import { transform } from "../src/transform";
import { DIJKSTRA, QUICKSORT } from "./cases";

const LENS: Lens = { graph: "g", dist: "dist", prev: "prev", settled: "settled", size: "d" };

function play(): { trace: Trace; all: Scene[] } {
  const s = new Session(transform("dijkstra", DIJKSTRA));
  const trace = s.run("dijkstra", [s.graph("g", TEACHING), "A"]);
  const p = new Player(trace);
  const all = [scene(p.store.snapshot(), trace, null, LENS)];
  while (p.next()) all.push(scene(p.store.snapshot(), trace, trace.steps[p.pos - 1], LENS));
  return { trace, all };
}
// the scene right after the step whose caption starts with `note`
const after = (r: { trace: Trace; all: Scene[] }, note: string): Scene => {
  const i = r.trace.steps.findIndex((s) => s.note?.startsWith(note));
  if (i < 0) throw new Error(`no step captioned ${note}`);
  return r.all[i + 1];
};
const vertex = (sc: Scene, id: string) => sc.graph!.vertices.find((v) => v.id === id)!;
// id, state, dist per vertex
const states = (sc: Scene): string[][] => sc.graph!.vertices.map((v) => [v.id, v.state, v.dist]);
const tree = (sc: Scene): string[] => sc.graph!.edges.filter((e) => e.tree).map((e) => e.id).sort();

describe("graph view", () => {
  const r = play();

  it("before the run every vertex is unseen, at its data position, with no distance", () => {
    const g = r.all[0].graph!;
    expect(g.vertices.map((v) => [v.id, v.x, v.y, v.state, v.dist])).toEqual(
      Object.entries(TEACHING.vertices).map(([id, f]) => [id, f.x, f.y, "unseen", ""]),
    );
    expect(g.edges.map((e) => [e.id, e.label, e.tree, e.read])).toContainEqual(["A-B", "4", false, false]);
    expect(g.edges.length).toBe(11);
  });

  it("a vertex with a distance that is not settled is the frontier, and its distance is tentative", () => {
    const sc = after(r, "B is now 4 away");
    expect([vertex(sc, "B").state, vertex(sc, "B").dist, vertex(sc, "B").written]).toEqual(["frontier", "4", true]);
    expect([vertex(sc, "A").state, vertex(sc, "A").dist]).toEqual(["settled", "0"]);
    expect(vertex(sc, "D").state).toBe("unseen");
    const later = after(r, "B is now 3 away");
    expect([vertex(later, "B").state, vertex(later, "B").dist]).toEqual(["frontier", "3"]);
  });

  it("settling writes the vertex and moves it out of the frontier", () => {
    const sc = after(r, "settle C at 2");
    expect([vertex(sc, "C").state, vertex(sc, "C").written]).toEqual(["settled", true]);
  });

  it("the edge being looked at is read, and only that edge", () => {
    const sc = after(r, "another edge out of A? A-C");
    expect(sc.graph!.edges.filter((e) => e.read).map((e) => e.id)).toEqual(["A-C"]);
  });

  it("current tags the vertex being expanded, live only while expand is the running frame", () => {
    const sc = after(r, "another edge out of A? A-B");
    expect(vertex(sc, "A").tags).toEqual([{ name: "current", live: true }]);
    const deeper = after(r, "queue B at 4");
    expect(vertex(deeper, "A").tags).toEqual([{ name: "current", live: false }]);
  });

  it("at the end every vertex is settled and the tree is seven edges", () => {
    const g = r.all[r.all.length - 1].graph!;
    expect(g.vertices.every((v) => v.state === "settled")).toBe(true);
    expect(g.vertices.map((v) => v.dist)).toEqual(["0", "3", "2", "8", "10", "14", "13", "16"]);
    expect(g.edges.filter((e) => e.tree).map((e) => e.id).sort()).toEqual(["A-C", "B-C", "B-D", "D-E", "D-F", "E-G", "F-H"]);
  });

  it("the queue is a seq row of records", () => {
    const sc = after(r, "queue C at 2");
    const row = sc.rows.find((x) => x.s === "pq")!;
    expect(row.slots.map((x) => x.label)).toEqual(["B 4", "C 2"]);
    expect(sc.tree).toBeNull();
  });

  it("the entry being taken is held over slot 0, and the min role is on it", () => {
    const sc = after(r, "take C at 2");
    expect(sc.held.map((h) => [h.name, h.label, h.over])).toEqual([["top", "C 2", { s: "pq", k: 0 }]]);
    expect(sc.roles.find((x) => x.name === "min")).toMatchObject({ held: true });
  });

  it("a region is clamped to its seq", () => {
    let children = 0;
    for (const sc of r.all) {
      for (const rg of sc.regions) {
        const len = sc.rows.find((x) => x.s === rg.s)?.slots.length ?? 0;
        expect(rg.from).toBeGreaterThanOrEqual(0);
        expect(rg.to).toBeLessThanOrEqual(len);
        if (rg.name === "children") children++;
      }
    }
    expect(children).toBeGreaterThan(0);
  });

  it("no lens, no graph: a sort's scene is what it was", () => {
    const s = new Session(transform("quicksort", QUICKSORT));
    const t = s.run("quicksort", [s.seq("a", [3, 1, 2])]);
    expect(scene(t.init, t, null).graph).toBeNull();
  });

  it("a vertex with no position is put on a circle", () => {
    const s = new Session(transform("dijkstra", DIJKSTRA));
    const t = s.run("dijkstra", [s.graph("g", { vertices: { A: {}, B: {} }, edges: [{ from: "A", to: "B", w: 1 }] }), "A"]);
    const g = scene(t.init, t, null, LENS).graph!;
    expect(g.vertices.map((v) => [Math.round(v.x), Math.round(v.y)])).toEqual([[1, 0], [-1, 0]]);
  });

  it.each(["constructor", "__proto__", "toString"])("a vertex called %s is unseen until it has a distance", (k) => {
    const s = new Session(transform("dijkstra", DIJKSTRA));
    const graph = { vertices: Object.fromEntries([["A", {}], [k, {}]]), edges: [{ from: "A", to: k, w: 3 }] };
    const t = s.run("dijkstra", [s.graph("g", graph), "A"]);
    const p = new Player(t);
    expect(states(scene(p.store.snapshot(), t, null, LENS))).toEqual([["A", "unseen", ""], [k, "unseen", ""]]);
    while (p.next());
    const end = scene(p.store.snapshot(), t, null, LENS);
    expect(states(end)).toEqual([["A", "settled", "0"], [k, "settled", "3"]]);
    expect(tree(end)).toEqual([`A-${k}`]);
  });

  it("the structures the lens reads are not rows, a tree or bookkeeping", () => {
    for (const sc of r.all) {
      expect(sc.rows.map((x) => x.s).filter((s) => s !== "pq")).toEqual([]);
      expect(sc.tree).toBeNull();
      expect(sc.roles.map((x) => x.name).filter((n) => n === "current")).toEqual([]);
    }
  });
});

describe("graph view, end to end on the teaching graph from A", () => {
  const r = play();

  it("once A is expanded: A settled at 0, B and C on the frontier at 4 and 2, the rest unseen", () => {
    const sc = after(r, "take C at 2");
    expect(states(sc)).toEqual([
      ["A", "settled", "0"],
      ["B", "frontier", "4"],
      ["C", "frontier", "2"],
      ...["D", "E", "F", "G", "H"].map((v) => [v, "unseen", ""]),
    ]);
    expect(tree(sc)).toEqual(["A-B", "A-C"]);
  });

  it("midway, once D is settled: four settled, E on the frontier by way of C, three unseen", () => {
    const sc = after(r, "settle D at 8");
    expect(states(sc)).toEqual([
      ["A", "settled", "0"],
      ["B", "settled", "3"],
      ["C", "settled", "2"],
      ["D", "settled", "8"],
      ["E", "frontier", "12"],
      ["F", "unseen", ""],
      ["G", "unseen", ""],
      ["H", "unseen", ""],
    ]);
    expect(tree(sc)).toEqual(["A-C", "B-C", "B-D", "C-E"]);
    expect(vertex(sc, "D").written).toBe(true);
  });

  it("at the end: all eight settled, the distances and the seven tree edges stay, current is gone", () => {
    const sc = r.all[r.all.length - 1];
    expect(states(sc)).toEqual(
      Object.entries({ A: 0, B: 3, C: 2, D: 8, E: 10, F: 14, G: 13, H: 16 }).map(([v, d]) => [v, "settled", String(d)]),
    );
    expect(tree(sc)).toEqual(["A-C", "B-C", "B-D", "D-E", "D-F", "E-G", "F-H"]);
    expect(sc.graph!.vertices.flatMap((v) => v.tags)).toEqual([]);
    expect(sc.stack).toEqual([]);
  });

  it("before dist, prev, settled and pq exist the view is the bare graph", () => {
    expect(Object.keys(r.trace.init)).not.toContain("dist");
    const made = r.trace.steps.findIndex((s) => s.ops.some((o) => o.o === "new" && o.s === "dist"));
    expect(made).toBeGreaterThanOrEqual(0);
    for (const sc of r.all.slice(0, made + 1)) {
      expect(sc.graph!.vertices.every((v) => v.state === "unseen" && v.dist === "")).toBe(true);
      expect(sc.graph!.edges.some((e) => e.tree)).toBe(false);
    }
  });

  it("stepping back gives the scene stepping forward gave: nothing depends on history", () => {
    const p = new Player(r.trace);
    p.seek(r.trace.steps.length);
    for (const at of [Math.floor(r.trace.steps.length / 2), 7, 1, 0]) {
      p.seek(at);
      expect(scene(p.store.snapshot(), r.trace, at ? r.trace.steps[at - 1] : null, LENS)).toEqual(r.all[at]);
    }
  });
});

describe("graphView on a hand-made snapshot", () => {
  const keyed = (vals: Record<string, number | string | boolean>) => ({ shape: "keyed" as const, vals });

  it("is null when the lens's graph is not in the snapshot", () => {
    expect(graphView({}, [], null, LENS)).toBeNull();
    expect(graphView({ g: { shape: "seq", items: [] } }, [], null, LENS)).toBeNull();
  });

  it("a prev naming a vertex not in the graph makes no tree edge and does not throw", () => {
    const snap: Snapshot = {
      g: graphStruct({ vertices: { A: {}, B: {} }, edges: [{ from: "A", to: "B", w: 1 }] }),
      dist: keyed({ A: 0, B: 1 }),
      prev: keyed({ B: "Z" }),
    };
    const g = graphView(snap, [], null, LENS)!;
    expect(g.edges.map((e) => e.tree)).toEqual([false]);
    expect(g.vertices.map((v) => v.id)).toEqual(["A", "B"]);
  });

  it("directed: a tree edge only from prev to the vertex, not backwards", () => {
    const snap: Snapshot = {
      g: graphStruct({ directed: true, vertices: { A: {}, B: {} }, edges: [{ from: "A", to: "B", w: 1 }, { from: "B", to: "A", w: 2 }] }),
      dist: keyed({ A: 0, B: 1 }),
      prev: keyed({ B: "A" }),
    };
    const g = graphView(snap, [], null, LENS)!;
    expect(g.edges.map((e) => [e.id, e.directed, e.tree, e.label])).toEqual([
      ["A>B", true, true, "1"],
      ["B>A", true, false, "2"],
    ]);
  });

  it("the edge label is the lens's label field, w when the lens names none", () => {
    const snap: Snapshot = { g: graphStruct({ vertices: { A: {}, B: {} }, edges: [{ from: "A", to: "B", w: 1, km: 7 }] }) };
    expect(graphView(snap, [], null, LENS)!.edges[0].label).toBe("1");
    expect(graphView(snap, [], null, { ...LENS, label: "km" })!.edges[0].label).toBe("7");
    expect(graphView(snap, [], null, { ...LENS, label: "none" })!.edges[0].label).toBe("");
  });
});

describe("regions past the end of a seq", () => {
  it("are cut at the seq's length, and one wholly past it is empty at the end", () => {
    const s = new Session(transform("quicksort", QUICKSORT));
    const t = s.run("quicksort", [s.seq("a", [3, 1, 2])]);
    const sp = t.spans[0];
    const snap: Snapshot = {
      ...t.init,
      [sp.frame]: { shape: "vars", vals: {} },
      [`anno:${sp.id}`]: {
        shape: "vars",
        vals: { part: { $range: { s: "a", from: 1, to: 9 } }, gone: { $range: { s: "a", from: 5, to: 7 } } },
      },
    };
    const sc = scene(snap, t, null);
    expect(sc.regions.map((x) => [x.name, x.from, x.to])).toEqual([
      ["part", 1, 3],
      ["gone", 3, 3],
    ]);
  });
});

describe("valText on records", () => {
  it("joins a record's fields, and brackets a record nested in one", () => {
    expect(valText({ $rec: { v: "B", d: 4 } })).toBe("B 4");
    expect(valText({ $rec: { at: { $rec: { x: 1, y: 2 } }, d: 3 } })).toBe("(1 2) 3");
    expect(valText({ $rec: {} })).toBe("");
  });
});
