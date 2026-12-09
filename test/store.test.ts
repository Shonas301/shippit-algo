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
    expect(() => store.apply({ o: "del", at: { s: "a", k: 0 }, was: { id: "a:0", v: 5 } })).toThrow("not in spike 1");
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
});
