import { describe, expect, it, vi } from "vitest";
import type { Op, Trace } from "../src/contract";
import { Session } from "../src/session";
import { transform } from "../src/transform";
import { QUICKSORT, REVERSE } from "./cases";

function sort(values: number[], directives = true): Trace {
  const s = new Session(transform("quicksort", QUICKSORT, { directives }));
  return s.run("quicksort", [s.seq("a", values)]);
}

const allOps = (t: Trace): Op[] => t.steps.flatMap((s) => s.ops);
const text = (t: Trace, at: number): string => {
  const r = t.source.ranges[at];
  return t.source.files[0].text.slice(r.start, r.end);
};

describe("quicksort trace", () => {
  const trace = sort([3, 1, 2]);

  it("the folded i++ rides on the swap step", () => {
    const step = trace.steps.find((s) => s.ops.some((o) => o.o === "swap") && text(trace, s.at).includes("a[j]"));
    expect(step).toBeDefined();
    expect(step?.ops.some((o) => o.o === "set" && o.at.k === "i" && String(o.at.s).startsWith("frame"))).toBe(true);
  });

  it("the comparison is a test step with its reads, result and caption", () => {
    const tests = trace.steps.filter((s) => s.kind === "test" && text(trace, s.at) === "a[j] < pivot");
    expect(tests.length).toBeGreaterThan(0);
    for (const s of tests) {
      expect(typeof s.result).toBe("boolean");
      expect(s.reads.some((l) => l.s === "a")).toBe(true);
      expect(s.note).toMatch(/^\d+ < pivot \d+\?$/);
    }
  });

  it("each call is a span with its own frame, and the frames nest", () => {
    const names = trace.spans.map((s) => trace.source.spans[s.def].name);
    expect(names[0]).toBe("quicksort");
    expect(names).toContain("partition");
    expect(trace.spans[0].parent).toBeNull();
    expect(trace.spans.slice(1).every((s) => s.parent !== null)).toBe(true);
    const made = allOps(trace).filter((o) => o.o === "new" && o.s.startsWith("frame")).length;
    const dropped = allOps(trace).filter((o) => o.o === "drop" && o.s.startsWith("frame")).length;
    expect(made).toBe(trace.spans.length);
    expect(dropped).toBe(trace.spans.length);
  });

  it("i and j are locals of the partition frame", () => {
    const partition = trace.spans.find((s) => trace.source.spans[s.def].name === "partition");
    const keys = allOps(trace).flatMap((o) => (o.o === "set" && o.at.s === partition?.frame ? [o.at.k] : []));
    expect(keys).toEqual(expect.arrayContaining(["a", "lo", "hi", "pivot", "i", "j"]));
  });

  it("regions and the pivot role are annotations, changed through ops", () => {
    const anno = allOps(trace).flatMap((o) => (o.o === "set" && o.at.s.startsWith("anno:") ? [o] : []));
    const names = new Set(anno.map((o) => o.at.k));
    expect(names).toEqual(new Set(["active", "pivot", "smaller"]));
    const smaller = anno.filter((o) => o.at.k === "smaller");
    expect(smaller[0].v).toEqual({ $range: { s: "a", from: 0, to: 0 } });
  });

  it("smaller first appears on the step that declares i, and nothing warns", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const t = sort([5, 2, 8, 2, 9, 1, 6]);
    expect(warn.mock.calls).toEqual([]);
    warn.mockRestore();
    const first = t.steps.find((s) => s.ops.some((o) => o.o === "set" && o.at.k === "smaller"));
    expect(text(t, first?.at ?? -1)).toBe("let i = lo");
  });

  it("without directives there are no captions, annotations or folded steps", () => {
    const bare = sort([3, 1, 2], false);
    expect(bare.steps.every((s) => s.note === undefined)).toBe(true);
    expect(allOps(bare).every((o) => !("s" in o && o.s.startsWith("anno:")))).toBe(true);
    expect(bare.steps.length).toBeGreaterThan(trace.steps.length);
  });
});

describe("the three-statement swap", () => {
  const run = (directives: boolean): Op[] => {
    const s = new Session(transform("reverse", REVERSE, { directives }));
    return allOps(s.run("reverse", [s.seq("a", [1, 2, 3, 4, 5])])).filter(
      (o) => o.o === "swap" || o.o === "move" || (o.o === "set" && o.at.s === "a"),
    );
  };

  it("folded, it is swaps", () => {
    expect(run(true).map((o) => o.o)).toEqual(["swap", "swap"]);
  });

  it("unfolded, each pair is three moves: up into t, across, and t put down", () => {
    expect(run(false).map((o) => o.o)).toEqual(["move", "move", "move", "move", "move", "move"]);
  });
});
