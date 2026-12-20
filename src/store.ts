import { own, setOwn } from "./bag";
import type { Fields, Held, Item, Loc, Op, Shape, Snapshot, Struct, StructId, Val } from "./contract";

/**
 * Reversible state mirror backing both the live {@link Tracer} and the trace
 * {@link Player}. Applies and undoes the nine {@link Op} variants without
 * ever re-executing the algorithm.
 */

/** Plain JSON-like projection of a snapshot with item identities stripped. */
export type Plain = Record<StructId, unknown>;

const fmt = (at: Loc): string => `${at.s}[${at.k ?? ""}]${at.f ? "." + at.f : ""}`;

function empty(shape: Shape): Struct {
  if (shape === "seq") return { shape, items: [] };
  if (shape === "nodes") return { shape, els: {} };
  if (shape === "graph") return { shape, verts: {}, edges: {} };
  return { shape, vals: {} };
}

export class Store {
  constructor(public structs: Snapshot = {}) {}

  /** Creates an isolated store seeded with a deep clone of `snap`. */
  static from(snap: Snapshot): Store {
    return new Store(structuredClone(snap));
  }

  /** Returns a deep-cloned snapshot of all structures currently in the store. */
  snapshot(): Snapshot {
    return structuredClone(this.structs);
  }

  /** Returns the structure `s`, throwing if it does not exist. */
  struct(s: StructId): Struct {
    const st = own(this.structs, s);
    if (!st) throw new Error(`store: no structure ${s}`);
    return st;
  }

  has(s: StructId): boolean {
    return Object.hasOwn(this.structs, s);
  }

  /** Reads the value at `at` across any shape (`seq` item value, `nodes`/`graph` field, or `vars`/`keyed` entry). */
  get(at: Loc): Val | undefined {
    const st = this.struct(at.s);
    if (st.shape === "seq") return this.item(at).v;
    if (st.shape === "nodes") return own(this.el(at).f, at.f as string);
    if (st.shape === "graph") return own(this.gfields(at), at.f as string);
    return own(st.vals, String(at.k)); // vars and keyed
  }

  /** Applies a single reversible op forward. */
  apply(op: Op): void {
    switch (op.o) {
      case "new":
        if (this.has(op.s)) throw new Error(`store: structure ${op.s} already exists`);
        setOwn(this.structs, op.s, empty(op.shape));
        if (op.from) {
          const st = this.struct(op.s);
          if (st.shape !== "seq") throw new Error(`store: only a seq is cut from somewhere: ${op.s}`);
          st.from = structuredClone(op.from);
        }
        return;
      case "drop":
        this.struct(op.s);
        delete this.structs[op.s];
        return;
      case "add":
        this.addEl(op.at, op.cls, op.v);
        return;
      case "rm":
        this.rmEl(op.at);
        return;
      case "set":
        if (op.item) this.place(op.at, op.item);
        else this.put(op.at, op.v);
        return;
      case "swap":
        this.swap(op.a, op.b);
        return;
      case "move":
        this.give(op.to, this.take(op.from, op.echo), op.from);
        return;
      case "ins":
        this.insert(op.at, op.item);
        return;
      case "del":
        if (this.struct(op.at.s).shape === "seq") this.remove(op.at);
        else this.take(op.at);
        return;
    }
  }

  /** Reverts a single op previously applied to this store. */
  undo(op: Op): void {
    switch (op.o) {
      case "new":
        this.struct(op.s);
        delete this.structs[op.s];
        return;
      case "drop":
        if (this.has(op.s)) throw new Error(`store: structure ${op.s} already exists`);
        setOwn(this.structs, op.s, structuredClone(op.was));
        return;
      case "add":
        this.rmEl(op.at);
        return;
      case "rm":
        this.addEl(op.at, op.cls, op.was);
        return;
      case "set":
        if (op.prev) this.place(op.at, op.prev);
        else this.put(op.at, op.was);
        return;
      case "swap":
        this.swap(op.a, op.b);
        return;
      case "move":
        this.give(op.from, this.take(op.to, op.was), op.lifted);
        return;
      case "ins":
        this.remove(op.at);
        return;
      case "del":
        if (this.struct(op.at.s).shape === "seq") this.insert(op.at, op.was);
        else this.give(op.at, op.was, "from" in op.was ? op.was.from : undefined);
        return;
    }
  }

  private nodes(at: Loc): Record<string, { cls: string; f: Record<string, Val> }> {
    const st = this.struct(at.s);
    if (st.shape !== "nodes") throw new Error(`store: ${at.s} is not a nodes structure`);
    return st.els;
  }

  private el(at: Loc): { cls: string; f: Record<string, Val> } {
    const el = own(this.nodes(at), at.k as string);
    if (!el) throw new Error(`store: no element ${fmt(at)}`);
    return el;
  }

  // the fields of a vertex or an edge
  private gfields(at: Loc): Fields {
    const st = this.struct(at.s);
    if (st.shape !== "graph") throw new Error(`store: ${at.s} is not a graph`);
    const k = String(at.k);
    const f = own(st.verts, k) ?? own(st.edges, k)?.f;
    if (!f || at.f === undefined) throw new Error(`store: no element ${fmt(at)}`);
    return f;
  }

  // where an item sits, by id, across every seq
  locate(id: string): Loc | null {
    for (const [s, st] of Object.entries(this.structs)) {
      if (st.shape !== "seq") continue;
      const k = st.items.findIndex((i) => i.id === id);
      if (k >= 0) return { s, k };
    }
    return null;
  }

  item(at: Loc): Item {
    const st = this.struct(at.s);
    if (st.shape !== "seq") throw new Error(`store: ${at.s} is not a seq`);
    const it = st.items[at.k as number];
    if (!it) throw new Error(`store: no slot ${fmt(at)}`);
    return it;
  }

  private items(at: Loc): Item[] {
    const st = this.struct(at.s);
    if (st.shape !== "seq") throw new Error(`store: ${at.s} is not a seq`);
    return st.items;
  }

  // the item a local holds, if any
  heldBy(at: Loc): Held | undefined {
    const st = this.struct(at.s);
    return st.shape === "vars" && st.held ? own(st.held, at.k as string) : undefined;
  }

  // takes the item out of a place. a seq slot gets `left` in its stead; a local just lets go
  private take(at: Loc, left?: Item): Item {
    const st = this.struct(at.s);
    if (st.shape === "seq") {
      const it = this.item(at);
      if (!left) throw new Error(`store: taking ${fmt(at)} needs an item to leave there`);
      this.place(at, left);
      return it;
    }
    if (st.shape !== "vars") throw new Error(`store: ${fmt(at)} can't hold an item`);
    const it = this.heldBy(at);
    if (!it || !st.held) throw new Error(`store: ${fmt(at)} holds no item`);
    delete st.held[at.k as string];
    if (!Object.keys(st.held).length) delete st.held;
    return it;
  }

  // a seq slot takes the item without its `from`; a local holds it with the slot it left
  private give(at: Loc, item: Item, from?: Loc): void {
    const st = this.struct(at.s);
    if (st.shape === "seq") {
      const { id, v, echo } = item;
      return this.place(at, echo ? { id, v, echo } : { id, v });
    }
    if (st.shape !== "vars") throw new Error(`store: ${fmt(at)} can't hold an item`);
    if (this.heldBy(at)) throw new Error(`store: ${fmt(at)} already holds an item`);
    if (!from) throw new Error(`store: ${fmt(at)} needs the seq slot its item left`);
    setOwn((st.held ??= {}), at.k as string, structuredClone({ ...item, from }));
  }

  private place(at: Loc, item: Item): void {
    this.item(at);
    this.items(at)[at.k as number] = structuredClone(item);
  }

  private insert(at: Loc, item: Item): void {
    const items = this.items(at);
    const k = at.k as number;
    if (!Number.isInteger(k) || k < 0 || k > items.length) throw new Error(`store: can't insert at ${fmt(at)}`);
    items.splice(k, 0, structuredClone(item));
  }

  private remove(at: Loc): void {
    this.item(at);
    this.items(at).splice(at.k as number, 1);
  }

  private addEl(at: Loc, cls: string, v: Record<string, Val>): void {
    const els = this.nodes(at);
    if (Object.hasOwn(els, at.k as string)) throw new Error(`store: element ${fmt(at)} already exists`);
    setOwn(els, at.k as string, { cls, f: structuredClone(v) });
  }

  private rmEl(at: Loc): void {
    this.el(at);
    delete this.nodes(at)[at.k as string];
  }

  private put(at: Loc, v: Val | undefined): void {
    const st = this.struct(at.s);
    if (st.shape === "seq") {
      if (v === undefined) throw new Error(`store: a seq slot can't be unset: ${fmt(at)}`);
      this.item(at).v = v;
      return;
    }
    const bag = st.shape === "nodes" ? this.el(at).f : st.shape === "graph" ? this.gfields(at) : st.vals;
    const key = st.shape === "nodes" || st.shape === "graph" ? (at.f as string) : String(at.k);
    if (v === undefined) delete bag[key];
    else setOwn(bag, key, v);
  }

  private swap(a: Loc, b: Loc): void {
    const sa = this.struct(a.s);
    const sb = this.struct(b.s);
    if (sa.shape !== "seq" || sb.shape !== "seq") throw new Error("store: swap is seq-only in spike 1");
    const ia = this.item(a);
    const ib = this.item(b);
    sa.items[a.k as number] = ib;
    sb.items[b.k as number] = ia;
  }
}

/**
 * Projects a snapshot into plain values with item identity stripped:
 * `seq` -> values array, `nodes` -> element map, `vars`/`keyed` -> value map,
 * `graph` -> `{ directed?, verts, edges }`. Structures matching `skip` are omitted.
 */
export function project(snap: Snapshot, skip: (s: StructId) => boolean = () => false): Plain {
  const out: Plain = {};
  for (const [s, st] of Object.entries(snap)) {
    if (skip(s)) continue;
    const plain =
      st.shape === "seq"
        ? st.items.map((i) => i.v)
        : st.shape === "nodes"
          ? st.els
          : st.shape === "graph"
            ? { ...(st.directed && { directed: true }), verts: st.verts, edges: st.edges }
            : st.vals;
    setOwn(out, s, plain);
  }
  return out;
}
