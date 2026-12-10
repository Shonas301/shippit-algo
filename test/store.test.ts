import { describe, expect, it } from "vitest";
import type { Op, Snapshot } from "../src/contract";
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
