import { readFileSync } from "node:fs";
import { vi } from "vitest";
import type { Session } from "../src/session";

export type Call = { action: string; args: unknown[] };

export type Case = {
  name: string;
  source: string;
  // builds the session's structures and returns the actions to run, in order
  script: (s: Session) => Call[];
  // runs the same actions on the untransformed module, returns the end state
  plain: (mod: Record<string, unknown>) => unknown;
  // reads the same end state back out of a finished session
  result: (firstArgs: unknown[]) => unknown;
  // relational seq algorithms only: the item ids of `a`, per slot, after the untransformed run on boxes
  oracle?: (mod: Record<string, unknown>) => string[];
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
];

// partition's `smaller` region names `i` above `let i`, so each tracer warns once. expected; any other warn still prints
const EXPECTED_HEAD = "tracer: annotation smaller on span partition ";
const EXPECTED_TAIL = "threw ReferenceError, treated as absent: Cannot access 'i' before initialization";
export function muteExpectedWarn(): void {
  const warn = console.warn;
  vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => {
    const m = String(a[0]);
    if (!(m.startsWith(EXPECTED_HEAD) && m.endsWith(EXPECTED_TAIL))) warn(...a);
  });
}
