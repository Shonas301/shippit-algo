import { describe, expect, it } from "vitest";
import type { Op, Trace } from "../src/contract";
import { Player } from "../src/player";
import { Session } from "../src/session";
import { transform } from "../src/transform";
import { INSERTION, MERGE, muteExpectedWarn, QUICKSORT, REVERSE } from "./cases";

// partition's `smaller` warn is expected; see muteExpectedWarn
muteExpectedWarn();

function run(source: string, action: string, values: number[], directives = true): Trace {
  const s = new Session(transform(action, source, { directives }));
  return s.run(action, [s.seq("a", values)]);
}

function ids(trace: Trace): string[] {
  const p = new Player(trace);
  while (p.next());
  const st = p.store.struct("a");
  return st.shape === "seq" ? st.items.map((i) => i.id) : [];
}

const allOps = (t: Trace): Op[] => t.steps.flatMap((s) => s.ops);

describe("identity follows the source's dataflow", () => {
  it("quicksort on [1,1] swaps the equal pair", () => {
    expect(ids(run(QUICKSORT, "quicksort", [1, 1]))).toEqual(["a:1", "a:0"]);
  });

  it("insertion sort shifts are moves and the key comes back from its local", () => {
    const t = run(INSERTION, "insertionSort", [3, 1, 2]);
    expect(ids(t)).toEqual(["a:1", "a:2", "a:0"]);
    expect(allOps(t).filter((o) => o.o === "move").length).toBe(2);
    expect(allOps(t).flatMap((o) => (o.o === "set" && o.item ? [o.item.id] : []))).toEqual(["a:1", "a:2"]);
  });

  it("an echo stands in the gap during a shift and is gone at the end", () => {
    const p = new Player(run(INSERTION, "insertionSort", [3, 1, 2]));
    let most = 0;
    while (p.next()) {
      const st = p.store.struct("a");
      if (st.shape === "seq") most = Math.max(most, st.items.filter((i) => i.echo).length);
    }
    expect(most).toBe(1);
    const end = p.store.struct("a");
    expect(end.shape === "seq" && end.items.some((i) => i.echo)).toBe(false);
  });

  it("reverse ends the same with and without @fold", () => {
    const want = ["a:4", "a:3", "a:2", "a:1", "a:0"];
    expect(ids(run(REVERSE, "reverse", [1, 2, 3, 4, 5], true))).toEqual(want);
    expect(ids(run(REVERSE, "reverse", [1, 2, 3, 4, 5], false))).toEqual(want);
  });

  it("merge sort's slices take the items and give them back", () => {
    const t = run(MERGE, "mergeSort", [3, 1, 2]);
    expect(ids(t)).toEqual(["a:1", "a:2", "a:0"]);
    const made = allOps(t).filter((o) => o.o === "new" && o.s.startsWith("a/")).length;
    const dropped = allOps(t).filter((o) => o.o === "drop" && o.s.startsWith("a/")).length;
    expect(made).toBeGreaterThan(0);
    expect(dropped).toBe(made);
  });

  it("a local rebound to an equal computed value no longer holds the item", () => {
    const src = `/** @action */
export function f(a: number[]): void {
  let x = a[0]
  x = 2 + 3
  a[1] = x
}`;
    expect(ids(run(src, "f", [5, 9]))).toEqual(["a:0", "a:1"]);
  });

  it("a destructuring target off the seq uses up its own token", () => {
    const src = `/** @action */
export function g(a: number[]): void {
  const b = [0]
  ;[b[0], a[1]] = [a[2], a[3]]
}`;
    expect(ids(run(src, "g", [1, 2, 7, 7]))).toEqual(["a:0", "a:3", "a:2", "a~1"]);
  });
});
