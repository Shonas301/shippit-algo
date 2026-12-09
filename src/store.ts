import type { Item, Loc, Op, Shape, Snapshot, Struct, StructId, Val } from "./contract";

export type Plain = Record<StructId, unknown>;

const fmt = (at: Loc): string => `${at.s}[${at.k ?? ""}]${at.f ? "." + at.f : ""}`;

function empty(shape: Shape): Struct {
  if (shape === "seq") return { shape, items: [] };
  if (shape === "nodes") return { shape, els: {} };
  return { shape, vals: {} };
}

export class Store {
  constructor(public structs: Snapshot = {}) {}

  static from(snap: Snapshot): Store {
    return new Store(structuredClone(snap));
  }

  snapshot(): Snapshot {
    return structuredClone(this.structs);
  }

  struct(s: StructId): Struct {
    const st = this.structs[s];
    if (!st) throw new Error(`store: no structure ${s}`);
    return st;
  }

  get(at: Loc): Val | undefined {
    const st = this.struct(at.s);
    if (st.shape === "seq") return this.item(at).v;
    if (st.shape === "nodes") return this.el(at).f[at.f as string];
    return st.vals[at.k as string];
  }

  apply(op: Op): void {
    switch (op.o) {
      case "new":
        if (this.structs[op.s]) throw new Error(`store: structure ${op.s} already exists`);
        this.structs[op.s] = empty(op.shape);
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
        this.place(op.to, this.item(op.from));
        this.place(op.from, op.echo);
        return;
      case "ins":
        this.insert(op.at, op.item);
        return;
      default:
        throw new Error(`store: op ${op.o} is not in spike 1`);
    }
  }

  undo(op: Op): void {
    switch (op.o) {
      case "new":
        this.struct(op.s);
        delete this.structs[op.s];
        return;
      case "drop":
        if (this.structs[op.s]) throw new Error(`store: structure ${op.s} already exists`);
        this.structs[op.s] = structuredClone(op.was);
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
        this.place(op.from, this.item(op.to));
        this.place(op.to, op.was);
        return;
      case "ins":
        this.remove(op.at);
        return;
      default:
        throw new Error(`store: op ${op.o} is not in spike 1`);
    }
  }

  private nodes(at: Loc): Record<string, { cls: string; f: Record<string, Val> }> {
    const st = this.struct(at.s);
    if (st.shape !== "nodes") throw new Error(`store: ${at.s} is not a nodes structure`);
    return st.els;
  }

  private el(at: Loc): { cls: string; f: Record<string, Val> } {
    const el = this.nodes(at)[at.k as string];
    if (!el) throw new Error(`store: no element ${fmt(at)}`);
    return el;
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
    if (els[at.k as string]) throw new Error(`store: element ${fmt(at)} already exists`);
    els[at.k as string] = { cls, f: structuredClone(v) };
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
    const bag = st.shape === "nodes" ? this.el(at).f : st.vals;
    const key = (st.shape === "nodes" ? at.f : at.k) as string;
    if (v === undefined) delete bag[key];
    else bag[key] = v;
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

// a snapshot without item identity: seq → values, nodes → elements, vars → values
export function project(snap: Snapshot, skip: (s: StructId) => boolean = () => false): Plain {
  const out: Plain = {};
  for (const [s, st] of Object.entries(snap)) {
    if (skip(s)) continue;
    out[s] = st.shape === "seq" ? st.items.map((i) => i.v) : st.shape === "nodes" ? st.els : st.vals;
  }
  return out;
}
