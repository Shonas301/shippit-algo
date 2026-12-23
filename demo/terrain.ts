import type { Trace } from "../src/contract";
import type { GraphData } from "../src/graph";
import { Player } from "../src/player";

/**
 * The terrain scene's ground as data: a painted grid, the graph it makes, where its
 * trace is cut into beats and cells, and its contour lines. Pure, no dom.
 */

// costs are row-major, N x N, whole numbers from 1 to MAX_COST

export const N = 10;
export const MAX_COST = 9;
export const idOf = (i: number): string => `${i % N},${Math.floor(i / N)}`;
export const cellOf = (id: string): number => {
  const [x, y] = id.split(",").map(Number);
  return y * N + x;
};

// an arc weighs what the cell it enters costs, so each side of a pair can differ: directed, 360 arcs
export function gridData(cost: number[]): GraphData {
  const vertices: GraphData["vertices"] = {};
  const edges: GraphData["edges"] = [];
  for (let i = 0; i < N * N; i++) {
    const x = i % N;
    const y = Math.floor(i / N);
    vertices[idOf(i)] = { x, y };
    for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
      const [tx, ty] = [x + dx, y + dy];
      if (tx < 0 || ty < 0 || tx >= N || ty >= N) continue;
      const j = ty * N + tx;
      edges.push({ from: idOf(i), to: idOf(j), w: cost[j] });
    }
  }
  return { directed: true, vertices, edges };
}

const fill = (f: (x: number, y: number) => number): number[] =>
  Array.from({ length: N * N }, (_, i) => f(i % N, Math.floor(i / N)));

export const GROUNDS: Record<string, () => number[]> = {
  flat: () => fill(() => 1),
  hill: () => fill((x, y) => (Math.hypot(x - 5.5, y - 4.5) < 2.6 ? 6 : 1)),
  river: () => fill((x, y) => ((x === 4 || x === 5) && y !== 7 ? 6 : 1)),
  wall: () => fill((x, y) => (y === 5 && x !== 8 ? 9 : 1)),
};

// step: how many steps had run when the pop began. v, d: the entry it takes
export type Pop = { step: number; v: string; d: number };
// beats[t]: how many steps have run once everything up to t is settled. a unit of cost in which nothing settles repeats
// the position before it. cells[k]: the same once k cells are settled
export type Cuts = { pops: Pop[]; beats: number[]; cells: number[] };

/** Cuts a dijkstra trace at each `pop`: per unit of cost, and per cell. */
export function cut(trace: Trace): Cuts {
  const p = new Player(trace);
  const spans = new Set(trace.spans.filter((s) => trace.source.spans[s.def].name === "pop").map((s) => s.id));
  const pops: Pop[] = [];
  trace.steps.forEach((step, i) => {
    if (!spans.delete(step.span)) return;
    p.seek(i);
    const pq = p.store.struct("pq");
    const top = pq?.shape === "seq" ? pq.items[0]?.v : undefined;
    if (typeof top !== "object" || top === null || !("$rec" in top)) throw new Error(`terrain: a pop at step ${i} with no queue`);
    const { v, d } = top.$rec;
    if (typeof v !== "string" || typeof d !== "number") throw new Error(`terrain: the queue entry at step ${i} is not a cell`);
    pops.push({ step: i, v, d });
  });
  const beats: number[] = [];
  for (const { step, d } of pops) while (beats.length < d) beats.push(step);
  beats.push(trace.steps.length);
  return { pops, beats, cells: [0, ...pops.slice(1).map((x) => x.step), trace.steps.length] };
}

export type Seg = [number, number, number, number];

// segments of the line between "within `level`" and beyond, in cell units. the line sits at level + 0.5: distances are
// whole, so it never runs through a point. each square is cut in four about its mean, so there are no saddles to guess
export function contour(dist: number[], level: number): Seg[] {
  const L = level + 0.5;
  // the outer half cell repeats the edge value, so a line reaches the border
  const pos = (i: number): number => (i === 0 ? 0 : i === N + 1 ? N : i - 0.5);
  const val = (x: number, y: number): number => {
    const c = (n: number): number => Math.max(0, Math.min(N - 1, n - 1));
    return dist[c(y) * N + c(x)];
  };
  const out: Seg[] = [];
  type P = [number, number, number];
  const cross = (a: P, b: P): [number, number] => {
    const t = (L - a[2]) / (b[2] - a[2]);
    return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
  };
  for (let y = 0; y <= N; y++) {
    for (let x = 0; x <= N; x++) {
      const q: P[] = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]].map(([a, b]) => [pos(a), pos(b), val(a, b)]);
      const mid: P = [(q[0][0] + q[1][0]) / 2, (q[0][1] + q[2][1]) / 2, (q[0][2] + q[1][2] + q[2][2] + q[3][2]) / 4];
      for (let k = 0; k < 4; k++) {
        const tri: P[] = [q[k], q[(k + 1) % 4], mid];
        const cuts = tri.flatMap((a, n) => {
          const b = tri[(n + 1) % 3];
          return a[2] < L !== b[2] < L ? [cross(a, b)] : [];
        });
        if (cuts.length === 2) out.push([...cuts[0], ...cuts[1]]);
      }
    }
  }
  return out;
}
