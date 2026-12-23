import { describe, expect, it } from "vitest";
import { drawnNames, notedMarks, notes, segments, toSource, waveMarks } from "../demo/annotated";
import { TEACHING } from "../demo/graphs";
import { codeMarks, scene } from "../demo/scene";
import type { Step } from "../src/contract";
import { Player } from "../src/player";
import { Session } from "../src/session";
import { transform } from "../src/transform";
import { AVL, DIJKSTRA, INSERTION, MERGE, QUICKSORT } from "./cases";

const SOURCES = { quicksort: QUICKSORT, insertion: INSERTION, mergesort: MERGE, avl: AVL, dijkstra: DIJKSTRA };

// the text under each class at every step of a run
function walk(name: "quicksort" | "insertion" | "mergesort", action: string, values: number[]) {
  const build = transform(name, SOURCES[name]);
  const s = new Session(build);
  const trace = s.run(action, [s.seq("a", values)]);
  const p = new Player(trace);
  const out: { step: Step; under: (cls: string) => string[] }[] = [];
  while (p.next()) {
    const step = trace.steps[p.pos - 1];
    const sc = scene(p.store.structs, trace, step);
    const marks = notedMarks(build, step, codeMarks(trace, step), drawnNames(sc));
    out.push({ step, under: (cls) => marks.filter((m) => m.cls.split(" ").includes(cls)).map((m) => build.source.slice(...m.at)) });
  }
  return out;
}

describe("annotated pane", () => {
  it.each(Object.entries(SOURCES))("%s: the pane is the file as written, and taking the notes out gives the plain pane", (name, source) => {
    const build = transform(name, source);
    expect(build.source).toBe(source);
    const shown = build.source.split("\n").filter((_, i) => build.lines.includes(i));
    build.display.split("\n").forEach((line, n) => expect(shown[n].startsWith(line)).toBe(true));
    expect(notes(build).length).toBe(source.match(/@(action|step|fold|role|region|inline)\b/g)?.length);
  });

  it.each(Object.entries(SOURCES))("%s: every range covers the same code in both panes", (name, source) => {
    const build = transform(name, source);
    for (const r of build.ranges) {
      const there = build.source.slice(toSource(build, r.start), toSource(build, r.end));
      const here = build.display.slice(r.start, r.end);
      // a function's range holds directives in the source and none in the display
      if (here.includes("\n")) expect(there.split("\n")[0].startsWith(here.split("\n")[0])).toBe(true);
      else expect(there).toBe(here);
    }
  });

  it("lights the @step that wrote the caption, and only when there is one", () => {
    const steps = walk("mergesort", "mergeSort", [3, 1, 2]);
    for (const { step, under } of steps) {
      const fired = under("fired");
      expect(fired.length).toBe(step.note === undefined ? 0 : 1);
      if (step.note === undefined) continue;
      // the template around its holes matches the caption it made
      const parts = /@step "(.*)"/.exec(fired[0])![1].split(/\{[^}]*\}/);
      let at = 0;
      for (const part of parts) {
        const i = step.note.indexOf(part, at);
        expect(i, `${fired[0]} -> ${step.note}`).toBeGreaterThanOrEqual(0);
        at = i + part.length;
      }
    }
  });

  it("underlines a role or region while the current frame draws it", () => {
    const steps = walk("quicksort", "quicksort", [3, 1, 2]);
    const swap = steps.find((s) => s.step.note?.startsWith("swap"))!;
    expect(swap.under("drawn")).toEqual(["// @role pivot = a[hi]", "// @region smaller = a[lo..i)"]);
    const base = steps.find((s) => s.step.note?.includes("fewer than two"))!;
    expect(base.under("drawn")).toEqual(["// @region active = a[lo..hi]"]);
  });

  it("counts a role on a graph vertex as drawn", () => {
    const s = new Session(transform("dijkstra", DIJKSTRA));
    const trace = s.run("dijkstra", [s.graph("g", TEACHING), "A"]);
    const n = trace.steps.findIndex((x) => x.note?.startsWith("another edge out of A"));
    const p = new Player(trace);
    p.seek(n + 1);
    const lens = { graph: "g", dist: "dist", prev: "prev", settled: "settled", size: "d" };
    expect(drawnNames(scene(p.store.structs, trace, trace.steps[n], lens))).toEqual(["current"]);
  });

  it("cuts text at every mark and loses none of it", () => {
    const got = segments("abcdef", [{ at: [1, 5], cls: "fn" }, { at: [2, 3], cls: "cur" }]);
    expect(got.map((s) => [s.text, s.cls])).toEqual([["a", ""], ["b", "fn"], ["c", "fn cur"], ["de", "fn"], ["f", ""]]);
  });
});

describe("sort captions", () => {
  const RUNS = [
    ["quicksort", "quicksort"],
    ["insertion", "insertionSort"],
    ["mergesort", "mergeSort"],
  ] as const;

  it.each(RUNS)("%s: no caption reads past an end", (name, action) => {
    for (const values of [[7], [1, 2, 3, 4], [4, 3, 2, 1], [2, 2, 1, 2, 1], [5, 2, 8, 2, 9, 1, 6]]) {
      for (const { step } of walk(name, action, values)) if (step.note) expect(step.note).not.toMatch(/undefined|null|NaN|object/);
    }
  });

  it.each(RUNS)("%s: every write to the array is captioned", (name, action) => {
    for (const { step } of walk(name, action, [5, 2, 8, 2, 9, 1, 6])) {
      if (step.writes.some((w) => w.s === "a")) expect(step.note, JSON.stringify(step.writes)).toBeDefined();
    }
  });

  it("merge sort tells the merge of [2, 1] in order", () => {
    expect(walk("mergesort", "mergeSort", [2, 1]).flatMap((s) => s.step.note ?? [])).toEqual([
      "2 in this range: fewer than two? then it is sorted",
      "sort the left half, slots 0 to 0",
      "1 in this range: fewer than two? then it is sorted",
      "sort the right half, slots 1 to 1",
      "1 in this range: fewer than two? then it is sorted",
      "both halves are sorted: merge them into slots 0 to 1",
      "copy out the left half, slots 0 to 0",
      "copy out the right half, slots 1 to 1",
      "2 <= 1? a tie takes the left, so equal items keep their order",
      "1 from the right goes to slot 0",
      "the right is used up: 2 goes to slot 1",
    ]);
  });
});

describe("the two lines of a wave", () => {
  it("are the edge's push and the settle in dijkstra.ts, once each", () => {
    const build = transform("dijkstra", DIJKSTRA);
    const marks = waveMarks(build);
    expect(marks.map((m) => [m.cls, build.display.slice(...m.at)])).toEqual([
      ["reach", "push(pq, { v: e.to, d })"],
      ["settle", "settled.add(top.v)"],
    ]);
  });

  it("throws on a file without them", () => {
    expect(() => waveMarks(transform("avl", AVL))).toThrow(/avl should say/);
  });
});
