import { idOf, MAX_COST, N } from "./terrain";

/**
 * A link to a run: what went in and where to stop, as a query string. Pure, no dom.
 *
 * The trace isn't in the link. The run is made again from its input, so `step` counts
 * steps of the algorithm as it is now: past the end it clamps, after an edit it may land elsewhere.
 */

export type Kind = "seq" | "tree" | "graph" | "grid";

// values: what a sort ran on. keys: every insert into the tree in order, repeats too. from: the graph's source.
// cost: what each cell of the painted grid costs to enter, row by row
export type Input = { kind: "seq"; values: number[] } | { kind: "tree"; keys: number[] } | { kind: "graph"; from: string } | { kind: "grid"; cost: number[]; from: string };
// cells: a grid's middle level. a grid's step counts places on the level the link names: units of cost, cells or steps
export type Run = { algo: string; input: Input; step: number; every: boolean; cells?: boolean };

export const MAX_VALUES = 32;
export const MAX_KEYS = 200;

export function parseNumbers(raw: string, max: number): number[] {
  const parts = raw.split(/[\s,]+/).filter(Boolean);
  if (parts.length > max) throw new Error(`at most ${max} values, got ${parts.length}`);
  return parts.map((p) => {
    const n = Number(p);
    if (!Number.isFinite(n)) throw new Error(`"${p}" is not a number`);
    return n;
  });
}

export function parseValues(raw: string): number[] {
  const values = parseNumbers(raw, MAX_VALUES);
  if (!values.length) throw new Error("enter some values, e.g. 5, 2, 8");
  return values;
}

// commas stay readable. each number is encoded on its own: the + in 1e+21 would come back as a space
const list = (ns: number[]): string => ns.map((n) => encodeURIComponent(String(n))).join(",");

/** The query string for a run, or null when its tree has more keys than a link takes. */
export function toSearch(run: Run): string | null {
  const { input } = run;
  const parts = [`algo=${encodeURIComponent(run.algo)}`];
  if (input.kind === "seq") parts.push(`values=${list(input.values)}`);
  else if (input.kind === "graph") parts.push(`from=${encodeURIComponent(input.from)}`);
  else if (input.kind === "grid") parts.push(`ground=${input.cost.join("")}`, `from=${input.from}`);
  else if (input.keys.length > MAX_KEYS) return null;
  else if (input.keys.length) parts.push(`keys=${list(input.keys)}`);
  if (run.step > 0) parts.push(`step=${run.step}`);
  if (run.every) parts.push("every=1");
  else if (run.cells) parts.push("cells=1");
  return `?${parts.join("&")}`;
}

/** Reads a run back. Null when the page was opened without one; throws on a link that names no real run. */
export function fromSearch(search: string, algos: Map<string, Kind>, vertices: string[]): Run | null {
  const q = new URLSearchParams(search);
  const algo = q.get("algo");
  if (algo === null) return null;
  const kind = algos.get(algo);
  if (!kind) throw new Error(`the link names no algorithm here: "${algo}"`);
  const step = q.get("step") ?? "0";
  if (!/^\d{1,9}$/.test(step)) throw new Error(`the link's step is not a step: "${step}"`);
  const every = q.get("every") === "1";
  const run = { algo, input: inputOf(kind, q, vertices), step: Number(step), every };
  return kind === "grid" ? { ...run, cells: !every && q.get("cells") === "1" } : run;
}

function inputOf(kind: Kind, q: URLSearchParams, vertices: string[]): Input {
  if (kind === "seq") return { kind, values: parseValues(q.get("values") ?? "") };
  if (kind === "tree") return { kind, keys: parseNumbers(q.get("keys") ?? "", MAX_KEYS) };
  const from = q.get("from") ?? "";
  if (kind === "grid") {
    const ground = q.get("ground") ?? "";
    if (ground.length !== N * N || !new RegExp(`^[1-${MAX_COST}]+$`).test(ground)) {
      throw new Error(`the link's ground is not ${N * N} costs from 1 to ${MAX_COST}`);
    }
    const cost = [...ground].map(Number);
    if (!cost.some((_, i) => idOf(i) === from)) throw new Error(`the link starts at no cell of the grid: "${from}"`);
    return { kind, cost, from };
  }
  if (!vertices.includes(from)) throw new Error(`the link starts at no vertex of the graph: "${from}"`);
  return { kind, from };
}
