import { describe, expect, it } from "vitest";
import type { Trace } from "../src/contract";
import { Player } from "../src/player";
import { Session } from "../src/session";
import { transform } from "../src/transform";
import { captions, frameNames, instrumentedLine, lineAt, seqView, sourcePair } from "../demo/how-facts";
import { AVL, INSERTION, muteExpectedWarn, QUICKSORT } from "./cases";

muteExpectedWarn();

// the how-it-works page runs these exact traces; its prose and figures lean on what's asserted here

function quick(): { trace: Trace; code: string } {
  const build = transform("quicksort", QUICKSORT);
  const s = new Session(build);
  return { trace: s.run("quicksort", [s.seq("a", [3, 1, 2])]), code: build.code };
}

describe("how page: quicksort [3, 1, 2]", () => {
  it("names each frame after its function", () => {
    const names = Object.values(frameNames(quick().trace));
    expect(names[0]).toBe("quicksort");
    expect(names).toContain("partition");
  });

  it("puts the swap caption on the destructuring line of the display source", () => {
    const { trace } = quick();
    const step = trace.steps.find((s) => s.note?.startsWith("swap"));
    expect(step?.note).toBe("swap 1 into slot 0");
    const text = trace.source.files[0].text;
    const r = trace.source.ranges.find((x) => x.id === step!.at)!;
    expect(text.split("\n")[lineAt(text, r.start)].trim()).toBe("[a[i], a[j]] = [a[j], a[i]]");
  });

  it("views the seq, frames, pivot and regions at the swap", () => {
    const { trace } = quick();
    const p = new Player(trace);
    p.seek(trace.steps.findIndex((s) => s.note?.startsWith("swap")) + 1);
    const v = seqView(p.store.snapshot(), "a", frameNames(trace));
    expect(v.items.map((i) => i.id)).toEqual(["a:1", "a:0", "a:2"]);
    expect(v.frames.map((f) => f.name)).toEqual(["quicksort", "partition"]);
    expect(v.frames[1].locals).toContain("i=1");
    expect(v.pivot).toBe("a:2");
    expect(v.active).toEqual({ from: 0, to: 3 });
    expect(v.smaller).toEqual({ from: 0, to: 1 });
  });

  it("ends sorted with every frame gone", () => {
    const { trace } = quick();
    const p = new Player(trace);
    p.seek(trace.steps.length);
    const v = seqView(p.store.snapshot(), "a", frameNames(trace));
    expect(v.items.map((i) => i.v)).toEqual([1, 2, 3]);
    expect(v.frames).toEqual([]);
  });

  it("finds the swap as written and as instrumented", () => {
    expect(sourcePair(QUICKSORT, "swap")).toBe('// @step "swap {a[j]} into slot {i}"\n[a[i], a[j]] = [a[j], a[i]]');
    expect(instrumentedLine(quick().code, "swap")).toMatch(/^\$\.at\(\d+, .*\[\$\.xt\(a\)\[i\], \$\.xt\(a\)\[j\]\] = \[\$\.xe\(a, j\), \$\.xe\(a, i\)\]$/);
  });

  it("fails loudly when the caption is not there", () => {
    expect(() => sourcePair(QUICKSORT, "nope")).toThrow(/no @step/);
    expect(() => instrumentedLine(quick().code, "nope")).toThrow(/no instrumented swap/);
  });

  it("throws on a struct that is not a seq", () => {
    const { trace } = quick();
    expect(() => seqView(trace.init, "b", {})).toThrow(/not a seq/);
  });
});

describe("how page: the identity figure", () => {
  // insertion sort [3, 1, 2], first pass: lift 1 into key, shift 3 right leaving an echo, put 1 down in slot 0
  it("matches the moves the figure draws", () => {
    const s = new Session(transform("insertion", INSERTION));
    const trace = s.run("insertionSort", [s.seq("a", [3, 1, 2])]);
    const moves = trace.steps.map((st) => st.ops.filter((o) => o.o === "move")).filter((m) => m.length);
    const [shift, down] = moves;
    expect(shift.map((m) => m.o === "move" && [m.from.k, m.to.k, m.echo?.v])).toEqual([
      [1, "key", 1],
      [0, 1, 3],
    ]);
    expect(down.map((m) => m.o === "move" && [m.from.k, m.to.k, m.lifted?.k])).toEqual([["key", 0, 1]]);
    const p = new Player(trace);
    p.seek(trace.steps.indexOf(trace.steps.find((st) => st.ops.some((o) => o.o === "move" && "lifted" in o))!) + 1);
    const a = p.store.snapshot().a;
    expect(a.shape === "seq" && a.items.map((i) => i.id)).toEqual(["a:1", "a:0", "a:2"]);
  });
});

describe("how page: avl left-right", () => {
  it("captions the double rotation in order", () => {
    const s = new Session(transform("avl", AVL));
    const tree = s.create("Tree");
    s.run("insert", [tree, 30]);
    s.run("insert", [tree, 10]);
    const last = s.run("insert", [tree, 20]);
    const text = captions(last).map((c) => c.text);
    const order = ["rotate left at 10 first", "10 becomes 20's left child", "rotate right at 30", "30 becomes 20's right child"];
    const at = order.map((o) => text.findIndex((t) => t.includes(o)));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((x, y) => x - y)).toEqual(at);
    expect(captions(last).find((c) => c.text.startsWith("balance 2 at 30"))?.result).toBe(true);
  });
});
