import { describe, expect, it } from "vitest";
import { fromSearch, MAX_KEYS, MAX_VALUES, parseValues, toSearch, type Kind, type Run } from "../demo/link";

const ALGOS = new Map<string, Kind>([["mergesort", "seq"], ["avl", "tree"], ["dijkstra", "graph"], ["terrain", "grid"]]);
const GROUND = "1234567899".repeat(10);
const COST = [...GROUND].map(Number);
const read = (s: string): Run | null => fromSearch(s, ALGOS, ["A", "B"]);

describe("a link to a run", () => {
  const runs: [string, Run, string][] = [
    ["a sort at a step", { algo: "mergesort", input: { kind: "seq", values: [5, 2, 2] }, step: 12, every: false }, "?algo=mergesort&values=5,2,2&step=12"],
    ["every step", { algo: "mergesort", input: { kind: "seq", values: [1] }, step: 0, every: true }, "?algo=mergesort&values=1&every=1"],
    ["odd numbers", { algo: "mergesort", input: { kind: "seq", values: [-3, 0.5, 1e21] }, step: 0, every: false }, "?algo=mergesort&values=-3,0.5,1e%2B21"],
    ["a tree, inserts in order with a repeat", { algo: "avl", input: { kind: "tree", keys: [30, 10, 30] }, step: 4, every: false }, "?algo=avl&keys=30,10,30&step=4"],
    ["an empty tree", { algo: "avl", input: { kind: "tree", keys: [] }, step: 0, every: false }, "?algo=avl"],
    ["a graph", { algo: "dijkstra", input: { kind: "graph", from: "B" }, step: 0, every: false }, "?algo=dijkstra&from=B"],
    ["a painted grid, by units of cost", { algo: "terrain", input: { kind: "grid", cost: COST, from: "5,1" }, step: 9, every: false, cells: false }, `?algo=terrain&ground=${GROUND}&from=5,1&step=9`],
    ["a painted grid, by cells", { algo: "terrain", input: { kind: "grid", cost: COST, from: "0,0" }, step: 0, every: false, cells: true }, `?algo=terrain&ground=${GROUND}&from=0,0&cells=1`],
    ["a painted grid, by steps", { algo: "terrain", input: { kind: "grid", cost: COST, from: "0,0" }, step: 7, every: true, cells: false }, `?algo=terrain&ground=${GROUND}&from=0,0&step=7&every=1`],
  ];
  it.each(runs)("%s: written, and read back the same", (_, run, search) => {
    expect(toSearch(run)).toBe(search);
    expect(read(search)).toEqual(run);
  });

  it("is null without an algorithm", () => {
    expect(read("")).toBeNull();
    expect(read("?utm_source=x")).toBeNull();
  });

  it("takes commas a chat app encoded", () => {
    expect(read("?algo=mergesort&values=5%2C2")?.input).toEqual({ kind: "seq", values: [5, 2] });
  });

  it("writes no link for a tree past the cap", () => {
    const keys = Array.from({ length: MAX_KEYS + 1 }, (_, i) => i);
    const run = (ks: number[]): Run => ({ algo: "avl", input: { kind: "tree", keys: ks }, step: 0, every: false });
    expect(toSearch(run(keys))).toBeNull();
    expect(read(toSearch(run(keys.slice(1))) ?? "")?.input).toEqual({ kind: "tree", keys: keys.slice(1) });
  });

  it.each([
    ["an unknown algorithm", "?algo=bogo", /no algorithm/],
    ["an Object.prototype name", "?algo=constructor", /no algorithm/],
    ["no values", "?algo=mergesort", /enter some values/],
    ["a value that isn't a number", "?algo=mergesort&values=1,<b>", /not a number/],
    ["an infinite value", "?algo=mergesort&values=1e999", /not a number/],
    ["too many values", `?algo=mergesort&values=${Array(MAX_VALUES + 1).fill(1).join(",")}`, /at most 32/],
    ["too many keys", `?algo=avl&keys=${Array(MAX_KEYS + 1).fill(1).join(",")}`, /at most 200/],
    ["no such vertex", "?algo=dijkstra&from=Z", /no vertex/],
    ["no ground", "?algo=terrain&from=0,0", /not 100 costs/],
    ["a short ground", `?algo=terrain&ground=${GROUND.slice(1)}&from=0,0`, /not 100 costs/],
    ["a ground with a free cell", `?algo=terrain&ground=0${GROUND.slice(1)}&from=0,0`, /not 100 costs/],
    ["no such cell", `?algo=terrain&ground=${GROUND}&from=10,0`, /no cell/],
    ["a cell written another way", `?algo=terrain&ground=${GROUND}&from=00,0`, /no cell/],
    ["a negative step", "?algo=avl&step=-1", /not a step/],
    ["a step that isn't whole", "?algo=avl&step=1.5", /not a step/],
  ])("throws on %s", (_, search, msg) => {
    expect(() => read(search)).toThrow(msg);
  });
});

it("parseValues takes commas, spaces or both", () => {
  expect(parseValues(" 5, 2  8,")).toEqual([5, 2, 8]);
});
