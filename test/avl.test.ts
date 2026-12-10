import { describe, expect, it } from "vitest";
import type { Op, Trace } from "../src/contract";
import { Player } from "../src/player";
import { Session } from "../src/session";
import { transform } from "../src/transform";
import { AVL, ROTATIONS, ints, shape } from "./cases";

function inserts(keys: number[]): { traces: Trace[]; root: () => unknown } {
  const s = new Session(transform("avl", AVL));
  const tree = s.create("Tree");
  const traces = keys.map((k) => s.run("insert", [tree, k]));
  return { traces, root: () => shape((tree as { root: never }).root) };
}

const spanNames = (traces: Trace[]): string[] =>
  traces.flatMap((t) => t.spans.map((s) => t.source.spans[s.def].name));
const count = (traces: Trace[], name: string): number => spanNames(traces).filter((n) => n === name).length;
const allOps = (t: Trace): Op[] => t.steps.flatMap((s) => s.ops);

type S = { key: number; height: number; left: S | null; right: S | null } | null;
function balanced(n: S, lo = -Infinity, hi = Infinity): number {
  if (!n) return 0;
  expect(n.key).toBeGreaterThan(lo);
  expect(n.key).toBeLessThan(hi);
  const l = balanced(n.left, lo, n.key);
  const r = balanced(n.right, n.key, hi);
  expect(Math.abs(l - r)).toBeLessThanOrEqual(1);
  expect(n.height).toBe(1 + Math.max(l, r));
  return n.height;
}

describe("avl insert trace", () => {
  it.each([
    ["left-left", 0, 1],
    ["right-right", 1, 0],
    ["left-right", 1, 1],
    ["right-left", 1, 1],
  ])("%s rotates left %i and right %i times", (label, left, right) => {
    const keys = ROTATIONS.find(([l]) => l === label)?.[1] ?? [];
    const { traces, root } = inserts(keys);
    expect(count(traces, "rotateLeft")).toBe(left);
    expect(count(traces, "rotateRight")).toBe(right);
    expect((root() as { key: number }).key).toBe(20);
    balanced(root() as S);
  });

  it("a rotation's scope is the node it was called on", () => {
    const { traces } = inserts([10, 20, 30]);
    const last = traces[2];
    const rot = last.spans.find((s) => last.source.spans[s.def].name === "rotateLeft");
    expect(rot?.scope).toEqual([{ s: "nodes", k: "n2" }]);
  });

  it("a new node exists for a step before anything points at it", () => {
    const { traces } = inserts([10, 20]);
    const t = traces[1];
    const added = t.steps.findIndex((s) => s.ops.some((o) => o.o === "add"));
    const linked = t.steps.findIndex((s) =>
      s.ops.some((o) => o.o === "set" && o.at.s === "nodes" && JSON.stringify(o.v) === JSON.stringify({ $ref: { s: "nodes", k: "n3" } })),
    );
    expect(added).toBeGreaterThanOrEqual(0);
    expect(linked).toBeGreaterThan(added);
  });

  it("retracing rewrites the same ref: a write with no op", () => {
    const { traces } = inserts([20, 10, 30, 5]);
    const t = traces[3];
    const noop = t.steps.filter((s) => s.writes.some((l) => l.f === "left" || l.f === "root") && !s.ops.some((o) => o.o === "set" && o.at.s === "nodes"));
    expect(noop.length).toBeGreaterThan(0);
  });

  it("each frame's node local is a pointer to an element", () => {
    const { traces } = inserts([20, 10]);
    const pointers = allOps(traces[1]).filter(
      (o) => o.o === "set" && o.at.s.startsWith("frame") && o.at.k === "node" && o.v !== null && typeof o.v === "object" && "$ref" in o.v,
    );
    expect(pointers.length).toBeGreaterThan(0);
  });

  it("mid-rotation the structure is not a tree: one node has two parents", () => {
    // inside a rotation the old parent link is still in place when the new one is written,
    // so some step has one node referenced by two fields
    const { traces } = inserts([10, 20, 30, 40, 50, 25, 45, 60, 70]);
    let seen = false;
    for (const t of traces) {
      const p = new Player(t);
      while (p.next()) {
        const nodes = p.store.snapshot().nodes;
        if (!nodes || nodes.shape !== "nodes") continue;
        const refs = Object.values(nodes.els).flatMap((el) =>
          Object.entries(el.f).flatMap(([f, v]) => (f !== "root" && v !== null && typeof v === "object" && "$ref" in v ? [String(v.$ref.k)] : [])),
        );
        if (new Set(refs).size < refs.length) seen = true;
      }
    }
    expect(seen).toBe(true);
  });

  it("a session is a list of actions over one living structure", () => {
    const keys = ints(3, 30, 50);
    const { traces, root } = inserts(keys);
    for (let i = 1; i < traces.length; i++) {
      const p = new Player(traces[i - 1]);
      while (p.next());
      expect(p.store.snapshot()).toEqual(traces[i].init);
    }
    balanced(root() as S);
  });

  it("height is inlined: no span of its own, its reads sit on the statement that called it", () => {
    const { traces } = inserts([20, 10]);
    expect(count(traces, "height")).toBe(0);
    const t = traces[1];
    const def = t.source.spans.findIndex((s) => s.name === "update");
    const inst = t.spans.find((s) => s.def === def);
    const step = t.steps.find((s) => s.span === inst?.id && s.kind === "stmt" && s.writes.some((l) => l.f === "height"));
    expect(step?.reads.filter((l) => l.f === "height").length).toBeGreaterThan(0);
    expect(step?.reads.some((l) => l.f === "left")).toBe(true);
  });

  it("captions: a double rotation is captioned at each pointer change", () => {
    const { traces } = inserts([30, 10, 20]);
    const t = traces[2];
    expect(count([t], "rotateLeft")).toBe(1);
    expect(count([t], "rotateRight")).toBe(1);
    const rot = new Set(t.spans.filter((sp) => t.source.spans[sp.def].name.startsWith("rotate")).map((sp) => sp.id));
    const links = t.steps.filter((s) => rot.has(s.span) && s.kind === "stmt" && s.writes.some((l) => l.f === "left" || l.f === "right"));
    expect(links).toHaveLength(4);
    expect(links.map((s) => s.note)).toEqual([
      "10 takes 20's left subtree as its right",
      "10 becomes 20's left child",
      "30 takes 20's right subtree as its left",
      "30 becomes 20's right child",
    ]);
    const notes = t.steps.flatMap((s) => (s.note ? [s.note] : []));
    expect(notes).toContain("rotate right at 30");
    expect(notes).toContain("20 > 10? rotate left at 10 first");
  });

  it("captions: none renders undefined or null, or throws, across the 30-key session", () => {
    const { traces } = inserts(ints(3, 30, 50));
    const notes = traces.flatMap((t) => t.steps.flatMap((s) => (s.note !== undefined ? [s.note] : [])));
    expect(notes.length).toBeGreaterThan(traces.length);
    for (const n of notes) {
      expect(n).not.toBe("");
      expect(n).not.toMatch(/undefined|null|NaN/);
    }
  });
});
