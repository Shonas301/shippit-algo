import { describe, expect, it } from "vitest";
import type { Op, Trace } from "../src/contract";
import { TEACHING } from "../demo/graphs";
import { Player } from "../src/player";
import { Session } from "../src/session";
import { transform } from "../src/transform";
import { DIJKSTRA } from "./cases";

function run(source = "A", target?: string): Trace {
  const s = new Session(transform("dijkstra", DIJKSTRA));
  return s.run("dijkstra", [s.graph("g", TEACHING), source, target]);
}
const ops = (t: Trace): Op[] => t.steps.flatMap((s) => s.ops);
const end = (t: Trace): Player => {
  const p = new Player(t);
  while (p.next());
  return p;
};
const vals = (p: Player, s: string): unknown => (p.store.struct(s) as { vals: unknown }).vals;

describe("dijkstra on the teaching graph, from A", () => {
  const t = run();

  it("ends with every distance and the shortest-path tree", () => {
    const p = end(t);
    expect(vals(p, "dist")).toEqual({ A: 0, B: 3, C: 2, D: 8, E: 10, F: 14, G: 13, H: 16 });
    expect(vals(p, "prev")).toEqual({ B: "C", C: "A", D: "B", E: "D", F: "D", G: "E", H: "F" });
    expect(Object.keys(vals(p, "settled") as object).sort()).toEqual(["A", "B", "C", "D", "E", "F", "G", "H"]);
    expect(p.store.struct("pq")).toEqual({ shape: "seq", items: [] });
    expect(p.store.struct("g")).toEqual(t.init.g);
  });

  it("settles each vertex once, nearest first", () => {
    const settled = ops(t).flatMap((o) => (o.o === "set" && o.at.s === "settled" ? [o.at.k] : []));
    expect(settled).toEqual(["A", "C", "B", "D", "E", "G", "F", "H"]);
  });

  it("three queue entries go stale: a shorter way was found after they were queued", () => {
    const stale = t.steps.filter((s) => s.kind === "test" && s.result && s.note?.includes("stale")).map((s) => s.note?.split(":")[0]);
    expect(stale).toEqual(["B at 4", "E at 12", "H at 18"]);
  });

  it("every entry pushed is one item with its own id, and only swaps and the pop moves reorder them", () => {
    const born = ops(t).flatMap((o) => (o.o === "ins" && o.at.s === "pq" ? [o.item] : []));
    expect(born.map((i) => i.id)).toEqual(Array.from({ length: 11 }, (_, n) => `pq:${n}`));
    expect(born[0].v).toEqual({ $rec: { v: "A", d: 0 } });
    const swaps = ops(t).filter((o) => o.o === "swap");
    expect(swaps.length).toBeGreaterThan(0);
    expect(swaps.every((o) => o.o === "swap" && o.a.s === "pq" && o.b.s === "pq")).toBe(true);
  });

  it("pop: the nearest entry is lifted into top, the last moves up, the slot it left is dropped", () => {
    const one = t.steps.find((s) => s.note?.startsWith("take A at 0"))!;
    expect(one.ops.map((o) => o.o)).toEqual(["move", "del"]);
    const two = t.steps.find((s) => s.note?.startsWith("take C at 2"))!;
    expect(two.ops.map((o) => o.o)).toEqual(["move", "move", "del"]);
    expect(two.ops[0]).toMatchObject({ from: { s: "pq", k: 0 }, to: { k: "top" } });
    expect(two.ops[1]).toMatchObject({ from: { s: "pq", k: 1 }, to: { s: "pq", k: 0 } });
    expect(two.ops[2]).toMatchObject({ at: { s: "pq", k: 1 } });
  });

  it("the loop over A's edges is a test step per edge, each reading that edge, and one more to end", () => {
    const first = t.spans.find((sp) => t.source.spans[sp.def].name === "expand")!;
    const text = t.source.files[0].text;
    const header = t.steps.filter((s) => {
      const r = t.source.ranges[s.at];
      return s.span === first.id && text.slice(r.start, r.end) === "const e of g.out(u)";
    });
    expect(header.map((s) => [s.kind, s.result, s.note])).toEqual([
      ["test", true, "another edge out of A? A-B, length 4"],
      ["test", true, "another edge out of A? A-C, length 2"],
      ["test", false, undefined],
    ]);
    expect(header.map((s) => s.reads.filter((l) => l.s === "g"))).toEqual([[{ s: "g", k: "A-B" }], [{ s: "g", k: "A-C" }], []]);
  });

  it("current names the vertex being expanded, in settle order", () => {
    const cur = ops(t).flatMap((o) => (o.o === "set" && o.at.k === "current" && o.at.s.startsWith("anno:") ? [o.v] : []));
    expect(cur).toEqual(["A", "C", "B", "D", "E", "G", "F", "H"].map((k) => ({ $ref: { s: "g", k } })));
  });

  it("min names the entry being taken, by item id", () => {
    const min = ops(t).find((o) => o.o === "set" && o.at.k === "min");
    expect(min).toMatchObject({ v: { $item: "pq:0" } });
  });

  it("nothing writes to the graph", () => {
    expect(ops(t).filter((o) => "at" in o && o.at.s === "g")).toEqual([]);
    expect(t.steps.flatMap((s) => s.writes).filter((l) => l.s === "g")).toEqual([]);
  });

  it("steps back to the start from anywhere", () => {
    const p = new Player(t);
    p.seek(Math.floor(t.steps.length / 2));
    p.seek(0);
    expect(p.store.snapshot()).toEqual(t.init);
  });
});

describe("dijkstra from H", () => {
  it("ends with every distance from H", () => {
    expect(vals(end(run("H")), "dist")).toEqual({ H: 0, F: 2, G: 3, E: 6, D: 8, B: 13, C: 14, A: 16 });
  });
});

describe("dijkstra with a target", () => {
  it("stops once the target is settled and leaves the rest of the queue", () => {
    const t = run("A", "E");
    const p = end(t);
    expect(Object.keys(vals(p, "settled") as object).sort()).toEqual(["A", "B", "C", "D", "E"]);
    expect(Object.keys(vals(p, "dist") as object).sort()).toEqual(["A", "B", "C", "D", "E", "F"]);
    expect((p.store.struct("pq") as { items: unknown[] }).items.length).toBe(2);
  });
});

describe("the heap on its own", () => {
  it("push a5 b3 c5 d1 e3 f3, pop, pop, push g0 ends g0 e3 f3 a5 c5, each entry keeping its push-order id", () => {
    const s = new Session(transform("dijkstra", DIJKSTRA));
    const h = s.seq("h", [] as unknown[]);
    const traces: Trace[] = [];
    for (const [v, d] of [["a", 5], ["b", 3], ["c", 5], ["d", 1], ["e", 3], ["f", 3]] as const) traces.push(s.run("push", [h, { v, d }]));
    traces.push(s.run("pop", [h]), s.run("pop", [h]), s.run("push", [h, { v: "g", d: 0 }]));
    const st = end(traces[traces.length - 1]).store.struct("h");
    if (st.shape !== "seq") throw new Error("h is not a seq");
    expect(st.items.map((i) => i.v)).toEqual(
      [["g", 0], ["e", 3], ["f", 3], ["a", 5], ["c", 5]].map(([v, d]) => ({ $rec: { v, d } })),
    );
    expect(st.items.map((i) => i.id)).toEqual(["h:6", "h:4", "h:5", "h:0", "h:2"]);
  });
});
