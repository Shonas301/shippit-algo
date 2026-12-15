import { readFileSync } from "node:fs";
import { TEACHING } from "../demo/graphs";
import { plainGraph, type GraphData } from "../src/graph";
import type { Session } from "../src/session";

export type Call = { action: string; args: unknown[] };

export type Case = {
  name: string;
  source: string;
  // builds the session's structures and returns the actions to run, in order
  script: (s: Session) => Call[];
  // runs the same actions on the untransformed module, returns the end state
  plain: (mod: Record<string, unknown>) => unknown;
  // reads the same end state back out of a finished session. returned: what the last action returned
  result: (firstArgs: unknown[], returned: unknown) => unknown;
  // relational seq algorithms only: the item ids of `seq`, per slot, after the untransformed run on boxes
  oracle?: (mod: Record<string, unknown>) => string[];
  // the seq 7a reads ids from. default "a"
  seq?: string;
  // false when an action removes items on purpose (a pop), so 7c does not apply
  conserves?: boolean;
};

// a number with identity: `<` and `>` go through valueOf, the object travels with the item
class Box {
  constructor(
    readonly v: number,
    readonly id: string,
  ) {}
  valueOf(): number {
    return this.v;
  }
}

const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), "utf8");
export const QUICKSORT = read("../algos/quicksort.ts");
export const AVL = read("../algos/avl.ts");
export const REVERSE = read("./fixtures/reverse.ts");
export const INSERTION = read("../algos/insertion.ts");
export const MERGE = read("../algos/mergesort.ts");
export const DIJKSTRA = read("../algos/dijkstra.ts");

// mulberry32: the inputs are seeded so a failure can be replayed
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function ints(seed: number, n: number, below: number): number[] {
  const next = rng(seed);
  return Array.from({ length: n }, () => Math.floor(next() * below));
}

export function seqCase(label: string, source: string, action: string, values: number[]): Case {
  return {
    name: `${action} ${label}`,
    source,
    script: (s) => [{ action, args: [s.seq("a", values)] }],
    plain: (mod) => {
      const a = values.slice();
      (mod[action] as (a: number[]) => void)(a);
      return a;
    },
    result: (first) => [...(first[0] as number[])],
    oracle: (mod) => {
      const boxes = values.map((v, i) => new Box(v, `a:${i}`));
      (mod[action] as (a: Box[]) => void)(boxes);
      return boxes.map((b) => b.id);
    },
  };
}

type N = { key: number; height: number; left: N | null; right: N | null };
export const shape = (n: N | null): unknown =>
  n && { key: n.key, height: n.height, left: shape(n.left), right: shape(n.right) };

export function avlCase(label: string, keys: number[]): Case {
  return {
    name: `avl insert ${label}`,
    source: AVL,
    script: (s) => {
      const tree = s.create("Tree");
      return keys.map((k) => ({ action: "insert", args: [tree, k] }));
    },
    plain: (mod) => {
      const tree = new (mod.Tree as new () => { root: N | null })();
      for (const k of keys) (mod.insert as (t: unknown, k: number) => void)(tree, k);
      return shape(tree.root);
    },
    result: (first) => shape((first[0] as { root: N | null }).root),
  };
}

export const ROTATIONS: [string, number[]][] = [
  ["left-left", [30, 20, 10]],
  ["right-right", [10, 20, 30]],
  ["left-right", [30, 10, 20]],
  ["right-left", [10, 30, 20]],
];

type Paths = { dist: Map<string, number>; prev: Map<string, string> };
const paths = (p: unknown): unknown => {
  const { dist, prev } = p as Paths;
  return { dist: [...dist.entries()].sort(), prev: [...prev.entries()].sort() };
};

export function graphCase(label: string, data: GraphData, source: string, target?: string): Case {
  return {
    name: `dijkstra ${label}`,
    source: DIJKSTRA,
    script: (s) => [{ action: "dijkstra", args: [s.graph("g", data), source, target] }],
    plain: (mod) => paths((mod.dijkstra as (...a: unknown[]) => unknown)(plainGraph(data), source, target)),
    result: (_first, returned) => paths(returned),
  };
}

export type HeapOp = { push: [string, number] } | { pop: true };

// drives push and pop over one seq. the oracle is the plain run on the same entries: an object is its own identity
export function heapCase(label: string, ops: HeapOp[]): Case {
  const entry = (op: { push: [string, number] }): { v: string; d: number } => ({ v: op.push[0], d: op.push[1] });
  const drive = (mod: Record<string, unknown>, h: unknown[], born?: Map<object, number>): unknown[] => {
    for (const op of ops) {
      if ("push" in op) {
        const e = entry(op);
        born?.set(e, born.size);
        (mod.push as (h: unknown[], e: unknown) => void)(h, e);
      } else (mod.pop as (h: unknown[]) => unknown)(h);
    }
    return h;
  };
  return {
    name: `heap ${label}`,
    source: DIJKSTRA,
    seq: "h",
    conserves: false,
    script: (s) => {
      const h = s.seq("h", [] as unknown[]);
      return ops.map((op) => ("push" in op ? { action: "push", args: [h, entry(op)] } : { action: "pop", args: [h] }));
    },
    plain: (mod) => drive(mod, []),
    result: (first) => [...(first[0] as unknown[])],
    oracle: (mod) => {
      const born = new Map<object, number>();
      return (drive(mod, [], born) as object[]).map((e) => `h:${born.get(e)}`);
    },
  };
}

// never pops an empty heap. few distinct priorities, so ties are common
export function heapOps(seed: number, n: number): HeapOp[] {
  const next = rng(seed);
  const out: HeapOp[] = [];
  let size = 0;
  for (let i = 0; i < n; i++) {
    if (size === 0 || next() < 0.6) {
      out.push({ push: [`e${i}`, Math.floor(next() * 6)] });
      size++;
    } else {
      out.push({ pop: true });
      size--;
    }
  }
  return out;
}

export function randomGraph(seed: number, n: number, p: number): GraphData {
  const next = rng(seed);
  const vertices = Object.fromEntries(Array.from({ length: n }, (_, i) => [`v${i}`, {}]));
  const edges: GraphData["edges"] = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (next() < p) edges.push({ from: `v${i}`, to: `v${j}`, w: 1 + Math.floor(next() * 9) });
    }
  }
  return { vertices, edges };
}

const GRID: GraphData = {
  vertices: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`n${i}`, { x: i % 3, y: Math.floor(i / 3) }])),
  edges: Array.from({ length: 9 }, (_, i) => i).flatMap((i) => [
    ...(i % 3 < 2 ? [{ from: `n${i}`, to: `n${i + 1}`, w: 1 }] : []),
    ...(i < 6 ? [{ from: `n${i}`, to: `n${i + 3}`, w: 1 }] : []),
  ]),
};

export const CASES: Case[] = [
  seqCase("[3,1,2]", QUICKSORT, "quicksort", [3, 1, 2]),
  seqCase("one element", QUICKSORT, "quicksort", [7]),
  seqCase("sorted", QUICKSORT, "quicksort", [1, 2, 3, 4, 5, 6]),
  seqCase("reversed", QUICKSORT, "quicksort", [6, 5, 4, 3, 2, 1]),
  seqCase("duplicates", QUICKSORT, "quicksort", [2, 2, 1, 2, 1]),
  seqCase("seed 1, 24 values under 10", QUICKSORT, "quicksort", ints(1, 24, 10)),
  seqCase("seed 2, 24 values under 1000", QUICKSORT, "quicksort", ints(2, 24, 1000)),
  seqCase("[1,1]", QUICKSORT, "quicksort", [1, 1]),
  ...ROTATIONS.map(([label, keys]) => avlCase(label, keys)),
  avlCase("seed 3, 30 keys under 50", ints(3, 30, 50)),
  seqCase("three-statement swap", REVERSE, "reverse", [1, 2, 3, 4, 5]),
  seqCase("[3,1,2]", INSERTION, "insertionSort", [3, 1, 2]),
  seqCase("duplicates", INSERTION, "insertionSort", [2, 2, 1, 2, 1]),
  seqCase("sorted", INSERTION, "insertionSort", [1, 2, 3, 4]),
  seqCase("seed 4, 16 values under 10", INSERTION, "insertionSort", ints(4, 16, 10)),
  seqCase("[3,1,2]", MERGE, "mergeSort", [3, 1, 2]),
  seqCase("one element", MERGE, "mergeSort", [7]),
  seqCase("sorted", MERGE, "mergeSort", [1, 2, 3, 4, 5, 6]),
  seqCase("duplicates", MERGE, "mergeSort", [2, 2, 1, 2, 1]),
  seqCase("seed 5, 16 values under 10", MERGE, "mergeSort", ints(5, 16, 10)),
  graphCase("teaching, from A", TEACHING, "A"),
  graphCase("teaching, from H", TEACHING, "H"),
  graphCase("teaching, A to E", TEACHING, "A", "E"),
  graphCase("one vertex", { vertices: { A: {} }, edges: [] }, "A"),
  graphCase("unreachable", { vertices: { A: {}, B: {}, C: {} }, edges: [{ from: "A", to: "B", w: 1 }] }, "A"),
  graphCase(
    "one-way",
    {
      directed: true,
      vertices: { A: {}, B: {}, C: {} },
      edges: [
        { from: "A", to: "B", w: 5 },
        { from: "A", to: "C", w: 1 },
        { from: "C", to: "B", w: 1 },
        { from: "B", to: "A", w: 1 },
      ],
    },
    "A",
  ),
  graphCase("3x3 grid, all ties", GRID, "n0"),
  graphCase("seed 6, 12 vertices", randomGraph(6, 12, 0.3), "v0"),
  heapCase("one entry", [{ push: ["a", 1] }, { pop: true }]),
  heapCase("ties", [
    { push: ["a", 5] },
    { push: ["b", 3] },
    { push: ["c", 5] },
    { push: ["d", 1] },
    { push: ["e", 3] },
    { push: ["f", 3] },
    { pop: true },
    { pop: true },
    { push: ["g", 0] },
  ]),
  heapCase("seed 7, 40 ops", heapOps(7, 40)),
];
