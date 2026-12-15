import { describe, expect, it } from "vitest";
import type { Op, Snapshot } from "../src/contract";
import { graphStruct } from "../src/graph";
import { Store, project } from "../src/store";

const base = (): Snapshot => ({
  a: { shape: "seq", items: [{ id: "a:0", v: 5 }, { id: "a:1", v: 3 }] },
  nodes: { shape: "nodes", els: { n1: { cls: "Node", f: { key: 7, left: null } } } },
  frame0: { shape: "vars", vals: { i: 0 } },
});

const ops: [string, Op][] = [
  ["new", { o: "new", s: "frame1", shape: "vars" }],
  ["drop", { o: "drop", s: "frame0", was: { shape: "vars", vals: { i: 0 } } }],
  ["add", { o: "add", at: { s: "nodes", k: "n2" }, cls: "Node", v: { key: 9, left: null } }],
  ["rm", { o: "rm", at: { s: "nodes", k: "n1" }, cls: "Node", was: { key: 7, left: null } }],
  ["set on a seq", { o: "set", at: { s: "a", k: 0 }, v: 8, was: 5 }],
  ["set on a field", { o: "set", at: { s: "nodes", k: "n1", f: "left" }, v: { $ref: { s: "nodes", k: "n1" } }, was: null }],
  ["set on a new var", { o: "set", at: { s: "frame0", k: "j" }, v: 2 }],
  ["swap", { o: "swap", a: { s: "a", k: 0 }, b: { s: "a", k: 1 } }],
  ["move", { o: "move", from: { s: "a", k: 1 }, to: { s: "a", k: 0 }, was: { id: "a:0", v: 5 }, echo: { id: "a~1", v: 3, echo: true } }],
  ["set an item", { o: "set", at: { s: "a", k: 0 }, v: 9, was: 5, item: { id: "x", v: 9 }, prev: { id: "a:0", v: 5 } }],
  ["ins", { o: "ins", at: { s: "a", k: 2 }, item: { id: "x", v: 1 } }],
];

describe("store", () => {
  it.each(ops)("%s: apply then undo is the identity", (_name, op) => {
    const store = Store.from(base());
    store.apply(op);
    expect(store.snapshot()).not.toEqual(base());
    store.undo(op);
    expect(store.snapshot()).toEqual(base());
  });

  it("swap moves items, not values", () => {
    const store = Store.from(base());
    store.apply({ o: "swap", a: { s: "a", k: 0 }, b: { s: "a", k: 1 } });
    expect(store.snapshot().a).toEqual({ shape: "seq", items: [{ id: "a:1", v: 3 }, { id: "a:0", v: 5 }] });
  });

  it("set keeps the item in its slot", () => {
    const store = Store.from(base());
    store.apply({ o: "set", at: { s: "a", k: 0 }, v: 8, was: 5 });
    expect(store.snapshot().a).toEqual({ shape: "seq", items: [{ id: "a:0", v: 8 }, { id: "a:1", v: 3 }] });
  });

  it("move relocates the item and leaves an echo", () => {
    const store = Store.from(base());
    store.apply({ o: "move", from: { s: "a", k: 1 }, to: { s: "a", k: 0 }, was: { id: "a:0", v: 5 }, echo: { id: "a~1", v: 3, echo: true } });
    expect(store.snapshot().a).toEqual({ shape: "seq", items: [{ id: "a:1", v: 3 }, { id: "a~1", v: 3, echo: true }] });
  });

  it("locate finds an item by id", () => {
    const store = Store.from(base());
    expect(store.locate("a:1")).toEqual({ s: "a", k: 1 });
    expect(store.locate("nope")).toBeNull();
  });

  it("is loud about what it can't do", () => {
    const store = Store.from(base());
    expect(() => store.apply({ o: "move", from: { s: "a", k: 0 }, to: { s: "a", k: 1 } })).toThrow("needs an item to leave there");
    expect(() => store.apply({ o: "set", at: { s: "nope", k: 0 }, v: 1 })).toThrow("no structure nope");
    expect(() => store.apply({ o: "set", at: { s: "a", k: 9 }, v: 1 })).toThrow("no slot a[9]");
    expect(() => store.apply({ o: "new", s: "a", shape: "seq" })).toThrow("already exists");
  });

  it("project drops item identity and skips on request", () => {
    expect(project(base(), (s) => s.startsWith("frame"))).toEqual({
      a: [5, 3],
      nodes: { n1: { cls: "Node", f: { key: 7, left: null } } },
    });
  });

  it("a local can be an item's only home: lift, put down, and both undo", () => {
    const store = Store.from({ ...base(), f: { shape: "vars", vals: { t: 5 } } });
    const before = store.snapshot();
    const lift: Op = { o: "move", from: { s: "a", k: 0 }, to: { s: "f", k: "t" }, echo: { id: "a~1", v: 5, echo: true } };
    const down: Op = { o: "move", from: { s: "f", k: "t" }, to: { s: "a", k: 1 }, was: { id: "a:1", v: 3 }, lifted: { s: "a", k: 0 } };
    store.apply(lift);
    expect(store.heldBy({ s: "f", k: "t" })).toEqual({ id: "a:0", v: 5, from: { s: "a", k: 0 } });
    expect(store.item({ s: "a", k: 0 })).toEqual({ id: "a~1", v: 5, echo: true });
    expect(() => store.apply(lift)).toThrow("already holds an item");
    const held = store.snapshot();
    store.apply(down);
    // back in a slot, the item forgets where it was lifted from
    expect(store.item({ s: "a", k: 1 })).toEqual({ id: "a:0", v: 5 });
    expect(store.struct("f")).toEqual({ shape: "vars", vals: { t: 5 } });
    store.undo(down);
    expect(store.snapshot()).toEqual(held);
    store.apply(down);
    store.undo(down);
    store.undo(lift);
    expect(store.snapshot()).toEqual(before);
    store.apply(lift);
    expect(store.snapshot()).toEqual(held);
  });

  it("a put down without `lifted` can't be undone into a local", () => {
    const store = Store.from({ ...base(), f: { shape: "vars", vals: { t: 5 }, held: { t: { id: "x", v: 5, from: { s: "a", k: 0 } } } } });
    const down: Op = { o: "move", from: { s: "f", k: "t" }, to: { s: "a", k: 1 }, was: { id: "a:1", v: 3 } };
    store.apply(down);
    expect(() => store.undo(down)).toThrow("needs the seq slot its item left");
  });

  it("a slice keeps where it was cut through new, drop and undo", () => {
    const store = Store.from(base());
    const before = store.snapshot();
    const made: Op = { o: "new", s: "a/1", shape: "seq", from: { s: "a", k: 1 } };
    store.apply(made);
    expect(store.struct("a/1")).toEqual({ shape: "seq", items: [], from: { s: "a", k: 1 } });
    const drop: Op = { o: "drop", s: "a/1", was: structuredClone(store.struct("a/1")) };
    const cut = store.snapshot();
    store.apply(drop);
    expect(store.structs["a/1"]).toBeUndefined();
    store.undo(drop);
    expect(store.snapshot()).toEqual(cut);
    store.undo(made);
    expect(store.snapshot()).toEqual(before);
    expect(() => store.apply({ o: "new", s: "v", shape: "vars", from: { s: "a", k: 0 } })).toThrow("only a seq");
  });

  it("del drops a held item or a seq slot, and undoes", () => {
    const store = Store.from({ ...base(), f: { shape: "vars", vals: { t: 5 }, held: { t: { id: "x", v: 5, from: { s: "a", k: 1 } } } } });
    const before = store.snapshot();
    const ops: Op[] = [
      { o: "del", at: { s: "f", k: "t" }, was: { id: "x", v: 5, from: { s: "a", k: 1 } } },
      { o: "del", at: { s: "a", k: 0 }, was: { id: "a:0", v: 5 } },
    ];
    for (const op of ops) store.apply(op);
    expect(store.heldBy({ s: "f", k: "t" })).toBeUndefined();
    expect(project(store.snapshot()).a).toEqual([3]);
    for (const op of ops.reverse()) store.undo(op);
    expect(store.snapshot()).toEqual(before);
    expect(store.heldBy({ s: "f", k: "t" })?.from).toEqual({ s: "a", k: 1 });
  });
});

// names every plain object answers to without having them
const INHERITED = ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"];

describe("store: a key named like an Object.prototype member", () => {
  it.each(INHERITED)("%s is absent until it is set, in vars and keyed, and undoes to absent", (k) => {
    for (const shape of ["vars", "keyed"] as const) {
      // a snapshot is an ordinary object, so start from one
      const s = Store.from({ m: { shape, vals: {} } });
      const before = s.snapshot();
      expect(s.get({ s: "m", k })).toBeUndefined();
      const ops: Op[] = [
        { o: "set", at: { s: "m", k }, v: 5 },
        { o: "set", at: { s: "m", k }, v: 6, was: 5 },
        { o: "set", at: { s: "m", k }, was: 6 },
      ];
      s.apply(ops[0]);
      expect(Object.entries((s.snapshot().m as { vals: object }).vals)).toEqual([[k, 5]]);
      s.apply(ops[1]);
      expect(s.get({ s: "m", k })).toBe(6);
      s.apply(ops[2]);
      expect(s.get({ s: "m", k })).toBeUndefined();
      for (const op of ops.reverse()) s.undo(op);
      expect(s.snapshot()).toEqual(before);
    }
  });

  it.each(INHERITED)("%s as a structure, an element, a field and a local that holds an item", (k) => {
    const s = Store.from({ a: { shape: "seq", items: [{ id: "a:0", v: 5 }] }, nodes: { shape: "nodes", els: {} }, f: { shape: "vars", vals: {} } });
    const before = s.snapshot();
    expect(() => s.struct(k)).toThrow(`no structure ${k}`);
    expect(() => s.get({ s: "nodes", k, f: "x" })).toThrow("no element");
    expect(s.heldBy({ s: "f", k })).toBeUndefined();
    const ops: Op[] = [
      { o: "new", s: k, shape: "keyed" },
      { o: "add", at: { s: "nodes", k }, cls: "Node", v: {} },
      { o: "set", at: { s: "nodes", k, f: k }, v: 1 },
      { o: "move", from: { s: "a", k: 0 }, to: { s: "f", k }, echo: { id: "a~1", v: 5, echo: true } },
    ];
    for (const op of ops) s.apply(op);
    expect(s.struct(k)).toEqual({ shape: "keyed", vals: {} });
    expect(Object.keys(project(s.snapshot()))).toContain(k);
    expect(s.get({ s: "nodes", k, f: k })).toBe(1);
    expect(s.heldBy({ s: "f", k })?.id).toBe("a:0");
    for (const op of ops.reverse()) s.undo(op);
    expect(s.snapshot()).toEqual(before);
  });
});

describe("store: keyed", () => {
  const start = (): Store => new Store({ dist: { shape: "keyed", vals: { A: 0 } } });

  it("set adds a key, changes it, and removes it when there is no v", () => {
    const s = start();
    s.apply({ o: "set", at: { s: "dist", k: "B" }, v: 4 });
    s.apply({ o: "set", at: { s: "dist", k: "B" }, v: 3, was: 4 });
    expect(s.get({ s: "dist", k: "B" })).toBe(3);
    s.apply({ o: "set", at: { s: "dist", k: "A" }, was: 0 });
    expect(s.snapshot().dist).toEqual({ shape: "keyed", vals: { B: 3 } });
    expect(s.get({ s: "dist", k: "A" })).toBeUndefined();
  });

  it("each set undoes to exactly what was there", () => {
    const s = start();
    const ops: Op[] = [
      { o: "new", s: "seen", shape: "keyed" },
      { o: "set", at: { s: "seen", k: "A" }, v: true },
      { o: "set", at: { s: "dist", k: "B" }, v: 4 },
      { o: "set", at: { s: "dist", k: "B" }, v: 3, was: 4 },
      { o: "set", at: { s: "dist", k: "A" }, was: 0 },
      { o: "set", at: { s: "dist", k: 7 }, v: 1 },
    ];
    const states = [s.snapshot()];
    for (const op of ops) {
      s.apply(op);
      states.push(s.snapshot());
    }
    for (let i = ops.length - 1; i >= 0; i--) {
      s.undo(ops[i]);
      expect(s.snapshot(), `undo ${i}`).toEqual(states[i]);
    }
  });

  it("a number key and its string are one key", () => {
    const s = start();
    s.apply({ o: "set", at: { s: "dist", k: 7 }, v: 1 });
    expect(s.get({ s: "dist", k: "7" })).toBe(1);
  });

  it("projects to its values", () => {
    expect(project(start().snapshot())).toEqual({ dist: { A: 0 } });
  });

  it("a seq slot still can't be unset", () => {
    expect(() => Store.from(base()).apply({ o: "set", at: { s: "a", k: 0 }, was: 5 })).toThrow("can't be unset");
  });
});

describe("store: graph", () => {
  const g = graphStruct({ vertices: { A: { x: 0, y: 0 }, B: { x: 1, y: 0 } }, edges: [{ from: "A", to: "B", w: 4 }] });
  const start = (): Store => new Store({ g: structuredClone(g) });

  it("reads a vertex field and an edge field", () => {
    const s = start();
    expect(s.get({ s: "g", k: "B", f: "x" })).toBe(1);
    expect(s.get({ s: "g", k: "A-B", f: "w" })).toBe(4);
  });

  it("sets a field and undoes it", () => {
    const s = start();
    const before = s.snapshot();
    const op: Op = { o: "set", at: { s: "g", k: "A-B", f: "w" }, v: 9, was: 4 };
    s.apply(op);
    expect(s.get({ s: "g", k: "A-B", f: "w" })).toBe(9);
    s.undo(op);
    expect(s.snapshot()).toEqual(before);
  });

  it("throws on an element that is not there, and on add", () => {
    const s = start();
    expect(() => s.get({ s: "g", k: "Z", f: "x" })).toThrow(/no element/);
    expect(() => s.apply({ o: "add", at: { s: "g", k: "C" }, cls: "", v: {} })).toThrow(/not a nodes structure/);
    expect(() => s.apply({ o: "rm", at: { s: "g", k: "A" }, cls: "", was: {} })).toThrow(/not a nodes structure/);
  });

  it("projects without its shape tag", () => {
    expect(project(start().snapshot())).toEqual({ g: { verts: g.verts, edges: g.edges } });
  });
});
