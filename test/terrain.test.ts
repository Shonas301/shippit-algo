import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cellOf, contour, cut, gridData, GROUNDS, idOf, N } from "../demo/terrain";
import { TerrainRun, type Level } from "../demo/terrain-run";
import type { Trace } from "../src/contract";
import type { GraphData } from "../src/graph";
import { Session } from "../src/session";
import { transform } from "../src/transform";

const BUILD = transform("dijkstra", readFileSync(new URL("../algos/dijkstra.ts", import.meta.url), "utf8"));
let traces = 0;
const trace = (g: GraphData, from: string): Trace => {
  traces++;
  const s = new Session(BUILD);
  return s.run("dijkstra", [s.graph("g", g), from]);
};
// coherent ground only makes the scene read. the cut has to hold on any
const rough = Array.from({ length: N * N }, (_, i) => 1 + ((i * 37) % 11) % 9);
const ALL: [string, number[]][] = [...Object.entries(GROUNDS).map(([k, f]): [string, number[]] => [k, f()]), ["rough", rough]];

describe.each(ALL)("terrain: %s", (_, cost) => {
  it.each(["0,0", "5,1"])("from %s, each beat settles what is that far, and a cell waits its own cost", (from) => {
    expect(gridData(cost).edges.length).toBe(360);
    const r = new TerrainRun(trace, cost, from);
    const { dist } = r;
    expect(r.end).toBe(Math.max(...dist) + 1);
    const lit = new Map<number, number>();
    for (let t = 0; t < r.end; t++) {
      r.seek(t + 1);
      expect(r.clock).toBe(t);
      const v = r.view()!;
      expect(v.settled.sort((a, b) => a - b)).toEqual(dist.flatMap((d, i) => (d <= t ? [i] : [])));
      expect(new Set(v.waiting.map((w) => w.cell)).size).toBe(v.waiting.length); // nothing stale
      for (const w of v.waiting) {
        if (!lit.has(w.cell)) lit.set(w.cell, t);
        expect(w.left).toBe(cost[w.cell] - (t - lit.get(w.cell)!));
      }
      expect(r.counts).toEqual({
        settled: dist.filter((d) => d === t).length,
        reached: [...lit.values()].filter((b) => b === t).length,
      });
    }
    expect(lit.size).toBe(N * N - 1);
  });

  it("each cell place settles one more cell, nearest first", () => {
    const r = new TerrainRun(trace, cost);
    r.setLevel("cells");
    let far = 0;
    for (let k = 1; k <= r.end; k++) {
      r.seek(k);
      expect(r.at).toBe(k);
      expect(r.view()!.settled.length).toBe(k);
      expect(r.counts.settled).toBe(1);
      const d = r.dist[cellOf(r.cell!)];
      expect(d).toBeGreaterThanOrEqual(far);
      expect(r.clock).toBe(d);
      far = d;
    }
    expect(r.view()!.waiting).toEqual([]);
  });
});

describe("terrain: a place in the run", () => {
  const hill = (): TerrainRun => new TerrainRun(trace, GROUNDS.hill());

  it("the hill has units of cost with no steps, and beats stop at them", () => {
    const { beats } = cut(trace(gridData(GROUNDS.hill()), "0,0"));
    const empty = beats.flatMap((p, t) => (t > 0 && p === beats[t - 1] ? [t] : []));
    expect(empty.length).toBeGreaterThan(0);
    const r = hill();
    r.seek(empty[0]);
    const before = r.view()!.waiting.map((w) => w.left);
    r.seek(empty[0] + 1);
    expect(r.view()!.waiting.map((w) => w.left)).toEqual(before.map((n) => n - 1));
    expect(r.counts).toEqual({ settled: 0, reached: 0 });
  });

  it("beats to a finer level and back is the same place, from every beat", () => {
    const r = hill();
    for (let at = 0; at <= r.end; at++) {
      r.setLevel("beats");
      r.seek(at);
      const was = [r.pos, r.clock, r.view()];
      for (const l of ["cells", "every", "beats"] as Level[]) {
        r.setLevel(l);
        expect([r.pos, r.clock, r.view()]).toEqual(was);
      }
      expect(r.at).toBe(at);
    }
  });

  it("a coarser level runs on to the end of the cell or the beat", () => {
    const r = hill();
    r.setLevel("every");
    r.seek(1000);
    const { clock } = r;
    r.setLevel("cells");
    expect(r.pos).toBeGreaterThanOrEqual(1000);
    expect(r.clock).toBe(clock);
    r.setLevel("beats");
    expect(r.at).toBe(clock + 1);
  });

  it("every step can be drawn, and places are clamped", () => {
    const r = hill();
    r.setLevel("every");
    for (let i = 0; i <= r.end; i++) {
      r.seek(i);
      const v = r.view();
      if (v) expect(v.waiting.every((w) => w.left >= 0)).toBe(true);
    }
    r.seek(1e9);
    expect(r.at).toBe(r.end);
    r.seek(-3);
    expect([r.at, r.view()]).toEqual([0, null]);
  });

  it("painting never traces, and goes back to the map", () => {
    const r = hill();
    const before = traces;
    expect(r.paint([3, 4], 9)).toBe(true);
    expect(r.paint([3, 4], 9)).toBe(false);
    expect([r.at, traces]).toEqual([0, before]);
    r.seek(4);
    expect(traces).toBe(before + 1);
    r.seek(8);
    expect(traces).toBe(before + 1);
    r.paint([3], 1);
    expect([r.at, r.view(), traces]).toEqual([0, null, before + 1]);
  });
});

it("a contour parts the cells within its level from the rest", () => {
  const dist = Array.from({ length: N * N }, (_, i) => i % N);
  const segs = contour(dist, 3);
  expect(segs.length).toBeGreaterThan(0);
  for (const [x1, , x2] of segs) expect([x1, x2]).toEqual([4, 4]);
  expect(contour(dist, 9)).toEqual([]);
  expect(idOf(cellOf("3,7"))).toBe("3,7");
});
