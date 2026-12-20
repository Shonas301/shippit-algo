import { own, setOwn } from "./bag";
import type { Item, Loc, Op, Snapshot, SpanDef, SpanInst, Step, StructId, Val } from "./contract";
import { adjacency, arcsOf, graphStruct, type Arc, type GraphData, type GraphStruct } from "./graph";
import { Store, type Plain } from "./store";

/**
 * Runtime tracer driven by the instrumented code emitted by `transform`.
 *
 * Maintains two synchronized views of every tracked structure:
 * - the real JS objects/proxies the algorithm executes against, and
 * - a reversible {@link Store} mirror updated via {@link Op}s on each step.
 *
 * Key mechanisms:
 * - **Step lifecycle**: `at()` / `enter()` / `exit()` close the previous step
 *   (settling node field writes, fusing swaps, evaluating annotations) before
 *   opening the next.
 * - **Transfer tokens**: `xe` / `xv` / `xn` / `xt` / `bind` track item identity
 *   through pure reads and assignments so moves leave echoes instead of duplicates.
 * - **Lift-on-overwrite**: overwriting a `seq` slot whose item is still held in
 *   a local lifts that item into the frame's `held` map before replacing the slot.
 * - **Swap fusion**: recognizes destructuring and temp-variable exchanges and
 *   collapses their move/set sequences into a single reversible `swap` op.
 */

// a role's get names a slot; the anno holds the item that was there when the slot last changed.
// needs: locals get names that are declared below it. get isn't called until the frame has them
export type AnnoDef = { name: string; kind: "role" | "region"; get: () => Val | undefined; needs?: string[] };
export type Ctor = new (...args: never[]) => object;

type Open = { step: Step; r: Set<string>; w: Set<string>; reopened: boolean };
type Token = Item | null;
type Keyed = Map<unknown, unknown> | Set<unknown>;
type Live = {
  inst: SpanInst;
  annos: AnnoDef[];
  anno: StructId | null;
  slots: Map<string, string>; // role → key of the slot it last bound from
  resume: number;
  pending: Token[]; // one per evaluated transfer position, this frame, this statement
  shadow: Map<string, { item: Token; v: unknown }>; // the item each local holds
  owned: StructId[]; // seqs this frame sliced; dropped on its exit
};

const key = (l: Loc): string => `${l.s}|${l.k ?? ""}|${l.f ?? ""}`;
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const sameLoc = (a: Loc, b: Loc): boolean => key(a) === key(b);
const locsOf = (o: Op): Loc[] => (o.o === "move" ? [o.from, o.to] : o.o === "swap" ? [o.a, o.b] : "at" in o ? [o.at] : []);
const touches = (o: Op, l: Loc): boolean =>
  o.o === "ins" || o.o === "del" ? o.at.s === l.s : locsOf(o).some((x) => sameLoc(x, l));
// ids the tracer makes for itself: the elements, a frame per span, its annotations
const reserved = (s: StructId): boolean => s === "nodes" || /^frame\d+$/.test(s) || s.startsWith("anno:");
const index = (p: string | symbol): number | null =>
  typeof p === "string" && /^(0|[1-9]\d*)$/.test(p) ? Number(p) : null;

export class Tracer {
  readonly store = new Store();
  steps: Step[] = [];
  spans: SpanInst[] = [];
  audits: Plain[] = [];

  private cur: Open | null = null;
  private stack: Live[] = [];
  private tick = 0;
  private muted = 0;
  private nextNode = 1;
  private locs = new WeakMap<object, Loc>();
  private seqs = new Map<StructId, unknown[]>();
  private nodes = new Map<string, Record<string, unknown>>();
  private warned = new Set<string>();
  private echoes = 0;
  private sliced = 0;
  private dead = new Set<StructId>();
  private homes = new Map<string, Loc>(); // item id → the local that is its only home
  private born = new Map<StructId, number>(); // per seq: ids handed out, so a pop never frees one
  private keyeds = new Map<StructId, Keyed>();
  private graphs = new Map<StructId, GraphStruct>();
  private path = new Set<object>(); // the records encode is inside of

  constructor(
    private defs: SpanDef[],
    private opts: { audit?: boolean } = {},
  ) {}

  // ---- structures

  /** Registers an input array as a tracked `seq` structure and returns its proxy. */
  seq<T>(name: string, values: T[]): T[] {
    this.free(name);
    const target = values.slice();
    setOwn(this.store.structs, name, {
      shape: "seq",
      items: target.map((v, i) => ({ id: `${name}:${i}`, v: this.encode(v) })),
    });
    this.born.set(name, target.length);
    return this.track(name, target);
  }

  // a structure the code makes for itself: named after its local, kept for the rest of the session
  make(name: string, target: unknown): unknown {
    const keyed = target instanceof Map || target instanceof Set;
    if (!Array.isArray(target) && !keyed) throw new Error(`tracer: can't track ${name}: not an array, a Map or a Set`);
    if (!this.cur) throw new Error(`tracer: ${name} was made outside a step`);
    if (name.startsWith("anno:")) this.free(name); // no suffix gets out of a kept prefix. no local is spelled so
    let s = name;
    for (let n = 2; reserved(s) || this.store.has(s) || this.dead.has(s); n++) s = `${name}#${n}`;
    if (keyed) return this.keyed(s, target);
    this.emit({ o: "new", s, shape: "seq" });
    this.born.set(s, 0);
    const proxy = this.track(s, [] as unknown[]);
    this.push(s, target);
    return proxy;
  }

  // a graph the scene hands in, before any action. the algorithm only reads it: each arc pulled is a read of that edge
  graph(name: string, data: GraphData): { out(u: string): Iterable<Arc> } {
    this.free(name);
    if (this.stack.length) throw new Error(`tracer: graph ${name} was given during an action`);
    const st = graphStruct(data);
    const adj = adjacency(st);
    setOwn(this.store.structs, name, st);
    this.graphs.set(name, structuredClone(st));
    const read = (k: string): void => this.read({ s: name, k });
    const g = Object.freeze({
      out: (u: string): Iterable<Arc> => {
        const arcs = arcsOf(adj, u);
        return {
          *[Symbol.iterator]() {
            for (const a of arcs) {
              read(a.id);
              yield a;
            }
          },
        };
      },
    });
    this.locs.set(g, { s: name });
    return g;
  }

  /** Instantiates a tracked node class inside the `nodes` structure and returns its proxy. */
  new(cls: Ctor, args: unknown[]): object {
    const target = new (cls as unknown as new (...a: unknown[]) => Record<string, unknown>)(...args);
    if (!this.store.has("nodes")) this.emit({ o: "new", s: "nodes", shape: "nodes" });
    const id = `n${this.nextNode++}`;
    const loc: Loc = { s: "nodes", k: id };
    const proxy = new Proxy(target, {
      get: (t, p, r) => {
        if (typeof p === "string" && Object.hasOwn(t, p)) this.read({ ...loc, f: p });
        return Reflect.get(t, p, r);
      },
      set: (t, p, v) => {
        if (typeof p !== "string") throw new Error("tracer: symbol fields are not in spike 1");
        t[p] = v;
        this.write({ ...loc, f: p });
        return true;
      },
    });
    this.locs.set(target, loc);
    this.locs.set(proxy, loc);
    this.nodes.set(id, target);
    this.emit({ o: "add", at: loc, cls: cls.name, v: this.fields(target) });
    return proxy;
  }

  // ---- what the instrumented module calls

  /** Opens a call or action span, creating its `frame<n>` vars structure and recording args. */
  enter(def: number, params: Record<string, unknown>): void {
    this.tick++;
    const parent = this.top();
    if (parent && this.cur) parent.resume = this.cur.step.at;
    this.close();
    const id = this.spans.length;
    const frame = `frame${id}`;
    const args = Object.values(params).map((v) => this.encode(v));
    const scope = args.flatMap((a) => (a !== null && typeof a === "object" && "$ref" in a ? [a.$ref] : []));
    const inst: SpanInst = { id, parent: parent ? parent.inst.id : null, def, args, scope, frame };
    this.spans.push(inst);
    this.stack.push({ inst, annos: [], anno: null, slots: new Map(), resume: -1, pending: [], shadow: new Map(), owned: [] });
    this.open(this.def(def).range, "enter", false);
    this.emit({ o: "new", s: frame, shape: "vars" });
    for (const [name, v] of Object.entries(params)) {
      this.emit({ o: "set", at: { s: frame, k: name }, v: this.encode(v) });
    }
  }

  /** Registers `@role` and `@region` annotation thunks for the current span. */
  anno(defs: AnnoDef[]): void {
    const live = this.need();
    live.annos = defs;
    live.anno = `anno:${live.inst.id}`;
    this.emit({ o: "new", s: live.anno, shape: "vars" });
  }

  /** Marks entry to a source range, diffing locals into the frame and optionally folding or captioning the step. */
  at(range: number, locals: Record<string, unknown>, fold = false, note?: () => string): void {
    this.need().pending.length = 0;
    this.tick++;
    this.diffLocals(locals);
    if (fold && this.cur) return;
    this.close();
    this.open(range, "stmt", false);
    if (note && this.cur) this.cur.step.note = this.quiet(note);
  }

  /** Marks the current step as a boolean `test` and returns `v` unchanged. */
  test<T>(_at: void, v: T): T {
    if (this.cur) {
      this.cur.step.kind = "test";
      this.cur.step.result = Boolean(v);
    }
    return v;
  }

  /** Closes the current span, dropping its annotation struct, frame, held homes, and owned slices. */
  exit(def: number): void {
    this.tick++;
    this.close();
    const live = this.need();
    if (live.inst.def !== def) throw new Error(`tracer: exit of span ${def} while in ${live.inst.def}`);
    this.open(this.def(def).range, "exit", false);
    if (live.anno) this.emit({ o: "drop", s: live.anno, was: structuredClone(this.store.struct(live.anno)) });
    this.emit({ o: "drop", s: live.inst.frame, was: structuredClone(this.store.struct(live.inst.frame)) });
    for (const [id, loc] of this.homes) if (loc.s === live.inst.frame) this.homes.delete(id); // a held item goes with its frame
    for (const s of live.owned) {
      this.emit({ o: "drop", s, was: structuredClone(this.store.struct(s)) });
      this.seqs.delete(s);
      this.dead.add(s);
    }
    this.stack.pop();
    this.tick++;
    this.close();
    const parent = this.top();
    if (parent) this.open(parent.resume, "stmt", true);
  }

  // k: a seq index, a vertex or edge id, or a key
  slot(of: object, k: number | string): Val {
    return { $ref: { s: this.locOf(of).s, k } };
  }

  range(seq: object, from: number, to: number, closed: boolean): Val {
    return { $range: { s: this.locOf(seq).s, from, to: closed ? to + 1 : to } };
  }

  // ---- transfers. the transform marks them, so identity follows the source's dataflow

  // an element read in a transfer position: pushes the item read, or null off a tracked seq
  xe(obj: unknown, k: PropertyKey): unknown {
    const v = (obj as Record<PropertyKey, unknown>)[k];
    const loc = typeof obj === "object" && obj !== null ? this.locs.get(obj) : undefined;
    const seq = loc ? this.seqs.get(loc.s) : undefined;
    const n = typeof k === "number" ? k : index(k);
    const ok = loc && seq && n !== null && Number.isInteger(n) && n >= 0 && n < seq.length;
    this.need().pending.push(ok ? structuredClone(this.store.item({ s: loc.s, k: n })) : null);
    return v;
  }

  // a local in a transfer position: the item it holds, if it still holds that value
  xv(name: string, v: unknown): unknown {
    const live = this.need();
    const held = live.shadow.get(name);
    live.pending.push(held && Object.is(held.v, v) ? held.item : null);
    return v;
  }

  // a branch of a transfer position that is not a leaf: keeps one token per position
  xn(v: unknown): unknown {
    this.need().pending.push(null);
    return v;
  }

  // a destructuring target: one that is not a tracked seq drops the token meant for it
  xt(obj: unknown): unknown {
    const loc = typeof obj === "object" && obj !== null ? this.locs.get(obj) : undefined;
    if (!loc || !this.seqs.has(loc.s)) this.need().pending.shift();
    return obj;
  }

  // a local bound from a transfer now holds that item; bound from anything else, none
  bind(name: string, v: unknown): unknown {
    const live = this.need();
    live.shadow.set(name, { item: live.pending.shift() ?? null, v });
    return v;
  }

  // for (const x of it): a test step per pull, true while there is another. the caption gets x as its argument.
  // over a tracked seq x holds the item, like `const x = a[k]`; over anything else it holds none
  *each<T>(
    range: number,
    locals: () => Record<string, unknown>,
    name: string,
    from: Iterable<T> | (() => Iterable<T>),
    note?: (x: T) => string,
  ): Generator<T, void, undefined> {
    let loc: Loc | undefined;
    let seq: T[] | undefined;
    let iter: Iterator<T> | null = null;
    let open = false; // closed by the loop only when it stops early, as for-of does
    try {
      for (let k = 0; ; k++) {
        this.at(range, locals());
        if (k === 0) {
          // inside the first test's step. a call in it closes that one and reopens it, so `cur` is read after
          const it = typeof from === "function" ? from() : from;
          loc = typeof it === "object" && it !== null ? this.locs.get(it) : undefined;
          seq = loc ? (this.seqs.get(loc.s) as T[] | undefined) : undefined;
          iter = seq ? null : it[Symbol.iterator]();
        }
        const c = this.cur as Open;
        c.step.kind = "test";
        c.step.result = false;
        let v: T;
        let item: Token = null;
        if (seq && loc) {
          if (k >= seq.length) return;
          this.read({ s: loc.s, k });
          v = seq[k];
          item = structuredClone(this.store.item({ s: loc.s, k }));
        } else {
          open = false; // a next() that throws is not closed either
          const r = (iter as Iterator<T>).next();
          if (r.done) return;
          open = true;
          v = r.value;
        }
        c.step.result = true;
        this.need().shadow.set(name, { item, v });
        if (note) c.step.note = this.quiet(() => note(v));
        yield v;
      }
    } finally {
      if (open) iter?.return?.();
    }
  }

  // ---- one action

  /** Prepares the tracer to record a new `@action` and returns the initial snapshot. */
  begin(): Snapshot {
    if (this.stack.length) throw new Error("tracer: begin inside a running action");
    this.steps = [];
    this.spans = [];
    this.audits = [];
    this.tick = 0;
    return this.store.snapshot();
  }

  /** Flushes the final open step at the end of an `@action`. */
  finish(): void {
    this.tick++;
    this.close();
  }

  // ---- the real structures, walked without the mirror

  /** Reads the live JS structures directly (bypassing the mirror store) for conformance auditing. */
  real(): Plain {
    const out: Plain = {};
    for (const [s, t] of this.seqs) setOwn(out, s, t.map((v) => this.encode(v)));
    for (const [s, t] of this.keyeds) {
      const kv: [unknown, unknown][] = t instanceof Set ? [...t].map((k) => [k, true]) : [...t];
      setOwn(out, s, Object.fromEntries(kv.map(([k, v]) => [String(k), this.encode(v)])));
    }
    for (const [s, st] of this.graphs) {
      setOwn(out, s, { ...(st.directed && { directed: true }), verts: st.verts, edges: st.edges });
    }
    if (this.nodes.size) {
      out.nodes = Object.fromEntries(
        [...this.nodes].map(([id, t]) => [id, { cls: t.constructor.name, f: this.fields(t) }]),
      );
    }
    return out;
  }

  /** Encodes a runtime JS value into a trace {@link Val}, cutting cyclic plain records to `$opaque`. */
  encode(v: unknown): Val {
    if (v === null || v === undefined) return null;
    if (typeof v === "number" || typeof v === "string" || typeof v === "boolean") return v;
    if (typeof v === "object") {
      const loc = this.locs.get(v);
      if (loc) return { $ref: loc };
      const proto = Object.getPrototypeOf(v);
      if (proto === Object.prototype || proto === null) return this.rec(v as Record<string, unknown>);
    }
    return { $opaque: typeof v };
  }

  // ---- internals

  private top(): Live | undefined {
    return this.stack[this.stack.length - 1];
  }

  private need(): Live {
    const live = this.top();
    if (!live) throw new Error("tracer: no span is open");
    return live;
  }

  private def(id: number): SpanDef {
    const d = this.defs[id];
    if (!d) throw new Error(`tracer: no span def ${id}`);
    return d;
  }

  // a name handed in from outside gets no suffix: it's free or it throws
  private free(name: StructId): void {
    if (reserved(name)) throw new Error(`tracer: ${name} is an id the tracer keeps for itself; give the structure another name`);
    if (this.store.has(name) || this.dead.has(name)) throw new Error(`tracer: structure ${name} already exists`);
  }

  private locOf(o: object): Loc {
    const loc = this.locs.get(o);
    if (!loc) throw new Error("tracer: an annotation names a value that is not tracked");
    return loc;
  }

  // only a record already on the way down is opaque. one reached twice is encoded twice
  private rec(v: Record<string, unknown>): Val {
    if (this.path.has(v)) return { $opaque: "object" };
    this.path.add(v);
    try {
      return { $rec: this.fields(v) };
    } finally {
      this.path.delete(v);
    }
  }

  private fields(t: Record<string, unknown>): Record<string, Val> {
    return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, this.encode(v)]));
  }

  private quiet<T>(fn: () => T): T {
    this.muted++;
    try {
      return fn();
    } finally {
      this.muted--;
    }
  }

  private read(loc: Loc): void {
    const c = this.cur;
    if (this.muted || !c) return;
    if (!c.r.has(key(loc))) {
      c.r.add(key(loc));
      c.step.reads.push(loc);
    }
  }

  private write(loc: Loc): void {
    const c = this.cur;
    if (!c) throw new Error(`tracer: write to ${key(loc)} outside a step`);
    if (!c.w.has(key(loc))) {
      c.w.add(key(loc));
      c.step.writes.push(loc);
    }
  }

  private emit(op: Op): void {
    this.store.apply(op);
    this.cur?.step.ops.push(op);
  }

  private open(range: number, kind: Step["kind"], reopened: boolean): void {
    const span = this.need().inst.id;
    this.cur = {
      step: { at: range, span, kind, reads: [], writes: [], ops: [], t: 0 },
      r: new Set(),
      w: new Set(),
      reopened,
    };
  }

  private close(): void {
    const c = this.cur;
    if (!c) return;
    this.settle(c);
    fuseSwaps(c.step.ops);
    this.evalAnnos(c.step.span);
    this.cur = null;
    const s = c.step;
    const blank = !s.reads.length && !s.writes.length && !s.ops.length && s.kind === "stmt";
    if (c.reopened && blank) return;
    s.t = this.tick;
    this.steps.push(s);
    if (this.opts.audit) this.audits.push(this.real());
  }

  private diffLocals(locals: Record<string, unknown>): void {
    const frame = this.need().inst.frame;
    for (const [name, raw] of Object.entries(locals)) {
      const at: Loc = { s: frame, k: name };
      const v = this.encode(raw);
      const held = this.store.heldBy(at);
      if (held && !same(v, this.store.get(at))) {
        // the local was given another value: the item it held is gone
        this.emit({ o: "del", at, was: structuredClone(held) });
        this.homes.delete(held.id);
      }
      this.setIfChanged(at, v);
    }
  }

  private setIfChanged(at: Loc, v: Val): void {
    const was = this.store.get(at);
    if (same(v, was)) return;
    const op: Op = { o: "set", at, v };
    if (was !== undefined) op.was = was;
    this.emit(op);
  }

  private settle(c: Open): void {
    for (const loc of c.step.writes) {
      if (this.seqs.has(loc.s) || this.dead.has(loc.s) || this.keyeds.has(loc.s)) continue; // placed as they happened
      const target = this.nodes.get(loc.k as string);
      if (!target) throw new Error(`tracer: write to an unknown element ${key(loc)}`);
      this.setIfChanged(loc, this.encode(target[loc.f as string]));
    }
  }

  private track<T>(name: StructId, target: T[]): T[] {
    const proxy = new Proxy(target, {
      get: (t, p, r) => {
        this.alive(name);
        if (p === "slice") return (start?: number, end?: number) => this.slice(name, start, end);
        if (p === "push") return (...vs: unknown[]) => this.push(name, vs);
        if (p === "pop") return () => this.pop(name);
        const k = index(p);
        if (k !== null) this.read({ s: name, k });
        return Reflect.get(t, p, r);
      },
      set: (t, p, v) => {
        this.alive(name);
        const k = index(p);
        if (k === null || k >= t.length) {
          throw new Error(`tracer: writing ${String(p)} on seq ${name} is not in spike 1`);
        }
        t[k] = v;
        this.write({ s: name, k });
        this.place({ s: name, k }, this.encode(v), this.top()?.pending.shift());
        return true;
      },
    });
    this.seqs.set(name, target as unknown[]);
    this.locs.set(target, { s: name });
    this.locs.set(proxy, { s: name });
    return proxy;
  }

  // a Map or a Set, followed key by key. a set member maps to true
  private keyed(name: StructId, target: Keyed): object {
    const proxy = makeKeyedProxy(name, target, {
      store: this.store,
      read: (loc) => this.read(loc),
      write: (loc) => this.write(loc),
      emit: (op) => this.emit(op),
      setIfChanged: (loc, v) => this.setIfChanged(loc, v),
      encode: (v) => this.encode(v),
    });
    this.keyeds.set(name, target);
    this.locs.set(target, { s: name });
    this.locs.set(proxy, { s: name });
    return proxy;
  }

  private alive(name: StructId): void {
    if (this.dead.has(name)) throw new Error(`tracer: seq ${name} was used after the frame that sliced it exited`);
  }

  // each value is an ins with a fresh id
  private push(name: StructId, vs: unknown[]): number {
    const t = this.seqs.get(name) as unknown[];
    for (const v of vs) {
      const at: Loc = { s: name, k: t.length };
      const n = this.born.get(name) ?? t.length;
      this.born.set(name, n + 1);
      t.push(v);
      this.write(at);
      this.emit({ o: "ins", at, item: { id: `${name}:${n}`, v: this.encode(v) } });
    }
    return t.length;
  }

  // a del of the last item. a local that still holds it keeps it, and the del takes the echo
  private pop(name: StructId): unknown {
    const t = this.seqs.get(name) as unknown[];
    if (!t.length) return undefined;
    const at: Loc = { s: name, k: t.length - 1 };
    this.lift(at);
    const v = t.pop();
    this.write(at);
    this.emit({ o: "del", at, was: structuredClone(this.store.item(at)) });
    return v;
  }

  // a.slice() moves the items into a new seq owned by this frame; the source keeps echoes
  private slice(src: StructId, start?: number, end?: number): unknown[] {
    const live = this.need();
    const values = this.seqs.get(src) as unknown[];
    const len = values.length;
    const norm = (x: number | undefined, d: number): number =>
      x === undefined ? d : x < 0 ? Math.max(len + Math.trunc(x), 0) : Math.min(Math.trunc(x), len);
    const from = norm(start, 0);
    const to = norm(end, len);
    const name = `${src}/${++this.sliced}`;
    this.emit({ o: "new", s: name, shape: "seq", from: { s: src, k: from } });
    const target: unknown[] = [];
    const proxy = this.track(name, target);
    for (let k = from; k < to; k++) {
      this.read({ s: src, k });
      const item = structuredClone(this.store.item({ s: src, k }));
      const at: Loc = { s: name, k: target.length };
      target.push(values[k]);
      this.write(at);
      this.emit({ o: "ins", at, item });
      const echo: Item = { id: `${src}~${++this.echoes}`, v: item.v, echo: true };
      this.emit({ o: "set", at: { s: src, k }, v: item.v, was: item.v, item: echo, prev: item });
    }
    live.owned.push(name);
    return proxy;
  }

  // a seq write. a transfer carries its item there; a computed write keeps the slot's
  private place(at: Loc, v: Val, tok: Token | undefined): void {
    const cur = this.store.item(at);
    if (tok && tok.id !== cur.id) {
      const from = this.store.locate(tok.id) ?? this.homes.get(tok.id);
      const there = from && (this.homes.has(tok.id) ? this.store.heldBy(from)?.v : this.store.get(from));
      if (from && same(there, v)) {
        this.lift(at);
        const was = structuredClone(this.store.item(at));
        if (this.homes.delete(tok.id)) {
          // the item comes back out of the local that held it
          const lifted = this.store.heldBy(from)?.from;
          this.emit({ o: "move", from, to: at, was, ...(lifted && { lifted: structuredClone(lifted) }) });
        } else {
          // move-on-write: the item leaves an echo of its value behind
          this.emit({ o: "move", from, to: at, was, echo: { id: `${from.s}~${++this.echoes}`, v, echo: true } });
        }
        return;
      }
      if (!from && same(tok.v, v)) {
        // the item was only in this statement's queue; it comes back
        this.emit({ o: "set", at, v, was: cur.v, item: structuredClone(tok), prev: structuredClone(cur) });
        return;
      }
    }
    // no token, the item onto its own slot, or a stale token
    this.setIfChanged(at, v);
  }

  // before a slot is overwritten: if a local of this frame still holds the slot's item, the item goes to that
  // local and the slot keeps an echo. the frame mirror is as of the last marker, so a binding made in this
  // same statement does not count
  private lift(at: Loc): void {
    const cur = this.store.item(at);
    const live = this.top();
    if (cur.echo || !live) return;
    for (const [name, h] of live.shadow) {
      const to: Loc = { s: live.inst.frame, k: name };
      if (h.item?.id !== cur.id || this.store.heldBy(to) || !same(this.store.get(to), this.encode(h.v))) continue;
      this.emit({ o: "move", from: at, to, echo: { id: `${at.s}~${++this.echoes}`, v: cur.v, echo: true } });
      this.homes.set(cur.id, to);
      return;
    }
  }

  // only the closing step's own span. an exit step closes after its span is popped, so it evaluates none
  private evalAnnos(span: number): void {
    const live = this.top();
    if (!live || live.inst.id !== span || !live.anno) return;
    for (const def of live.annos) {
      // at() diffs the locals in before it closes, so the step that declares the last one is the first read
      if (def.needs?.some((k) => this.store.get({ s: live.inst.frame, k }) === undefined)) continue;
      const v = this.quiet(() => {
        try {
          return def.get();
        } catch (err) {
          // a name the transform couldn't place: a typo, or a local of an inner block
          // not rethrown; warned once per (def, annotation) so a real typo still surfaces
          if (!(err instanceof ReferenceError)) throw err;
          const k = `${live.inst.def}|${def.name}`;
          if (!this.warned.has(k)) {
            this.warned.add(k);
            const d = this.def(live.inst.def);
            const where = `tracer: annotation ${def.name} on span ${d.name} (def ${d.id})`;
            console.warn(`${where} threw ReferenceError, treated as absent: ${err.message}`);
          }
          return undefined;
        }
      });
      if (v === undefined) continue;
      if (def.kind === "region") {
        this.setIfChanged({ s: live.anno, k: def.name }, v);
        continue;
      }
      // a role: rebinds only when its slot expression moves, or its item is in no seq and no local any more.
      // out of range is absent for now
      if (v === null || typeof v !== "object" || !("$ref" in v)) throw new Error(`tracer: role ${def.name} names no slot`);
      const at = v.$ref;
      const st = own(this.store.structs, at.s);
      if (st?.shape === "graph" || st?.shape === "keyed") {
        // a vertex, an edge or a key is its own identity: the role stays a ref. one not there binds nothing
        const k = String(at.k);
        const there = st.shape === "graph" ? Object.hasOwn(st.verts, k) || Object.hasOwn(st.edges, k) : Object.hasOwn(st.vals, k);
        if (there) this.setIfChanged({ s: live.anno, k: def.name }, v);
        continue;
      }
      if (st?.shape !== "seq") throw new Error(`tracer: role ${def.name} names ${at.s}, which is not a seq, a graph or a keyed`);
      const anno: Loc = { s: live.anno, k: def.name };
      const had = this.store.get(anno);
      const gone = had !== null && typeof had === "object" && "$item" in had && !this.store.locate(had.$item) && !this.homes.has(had.$item);
      const k = at.k as number;
      if (!Number.isInteger(k) || k < 0 || k >= st.items.length) {
        if (!gone) continue;
        live.slots.delete(def.name);
        this.emit({ o: "set", at: anno, was: had });
        continue;
      }
      if (!gone && live.slots.get(def.name) === key(at)) continue;
      live.slots.set(def.name, key(at));
      this.setIfChanged(anno, { $item: st.items[k].id });
    }
  }
}

// ---- standalone helpers

type KeyedHooks = {
  store: Store;
  read: (loc: Loc) => void;
  write: (loc: Loc) => void;
  emit: (op: Op) => void;
  setIfChanged: (loc: Loc, v: Val) => void;
  encode: (v: unknown) => Val;
};

/** Wraps a `Map` or `Set` in a proxy that mirrors every read/write/iteration into a `keyed` struct. */
function makeKeyedProxy(name: StructId, target: Keyed, hooks: KeyedHooks): object {
  const at = (k: unknown): Loc => {
    if (typeof k !== "string" && !(typeof k === "number" && Number.isFinite(k))) {
      throw new Error(`tracer: keyed ${name} takes string or number keys, got ${typeof k} ${String(k)}`);
    }
    return { s: name, k };
  };
  const put = (k: unknown, v: Val): void => {
    const loc = at(k);
    hooks.write(loc);
    hooks.setIfChanged(loc, v);
  };
  const map = target instanceof Map ? target : null;
  const set = target instanceof Set ? target : null;
  for (const k of target.keys()) at(k); // a bad key throws before anything is made
  hooks.emit({ o: "new", s: name, shape: "keyed" });
  for (const [k, v] of target.entries()) put(k, map ? hooks.encode(v) : true);

  const read = (k: unknown): void => hooks.read(at(k));
  // an iteration reads each key as it yields it
  function* walk<T>(it: Iterable<T>, keyOf: (x: T) => unknown): Generator<T, undefined, undefined> {
    for (const x of it) {
      read(keyOf(x));
      yield x;
    }
    return undefined;
  }
  const entries = (): Generator<[unknown, unknown], undefined, undefined> => walk(target.entries(), (e) => e[0]);
  const api: Record<string | symbol, unknown> = {
    has: (k: unknown) => (hooks.read(at(k)), target.has(k)),
    delete: (k: unknown) => {
      const loc = at(k);
      if (!target.has(k)) return false;
      const was = hooks.store.get(loc);
      target.delete(k);
      hooks.write(loc);
      hooks.emit({ o: "set", at: loc, ...(was !== undefined && { was }) });
      return true;
    },
    clear: () => {
      throw new Error(`tracer: clear on keyed ${name} is not built`);
    },
    keys: () => walk(target.keys(), (k) => k),
    entries,
    forEach: (fn: (v: unknown, k: unknown, self: object) => void, thisArg?: unknown) => {
      for (const [k, v] of entries()) fn.call(thisArg, v, k, proxy);
    },
  };
  if (map) {
    api.get = (k: unknown) => (hooks.read(at(k)), map.get(k));
    // at(k) first: a bad key throws before the map changes
    api.set = (k: unknown, v: unknown) => (at(k), map.set(k, v), put(k, hooks.encode(v)), proxy);
    api.values = () => (function* () {
      for (const [, v] of entries()) yield v;
    })();
    api[Symbol.iterator] = entries;
  } else if (set) {
    api.add = (k: unknown) => (at(k), set.add(k), put(k, true), proxy);
    api.values = api.keys;
    api[Symbol.iterator] = api.keys;
  }
  const proxy: object = new Proxy(target, {
    get: (t, p) => {
      if (p === "size") return t.size;
      if (Object.hasOwn(api, p)) return api[p];
      const v: unknown = Reflect.get(t, p, t);
      // a method not followed here would change or read the real structure behind the mirror's back
      if (typeof v === "function" && p !== "constructor") {
        throw new Error(`tracer: ${String(p)} on keyed ${name} is not built`);
      }
      return v;
    },
  });
  return proxy;
}

/**
 * Collapses two-slot exchanges in `ops` into a single reversible `swap` op.
 * Handles both destructuring swaps (`move` followed by `set` from queue) and
 * temp-variable swaps (lift to local, `move`, put down from local).
 */
function fuseSwaps(ops: Op[]): void {
  const clear = (lo: number, hi: number, ...ls: Loc[]): boolean =>
    !ops.slice(lo + 1, hi).some((o) => ls.some((l) => touches(o, l)));
  const order = (x: Loc, y: Loc): [Loc, Loc] =>
    (x.s === y.s ? (x.k as number) <= (y.k as number) : x.s < y.s) ? [x, y] : [y, x];
  for (let m = 0; m < ops.length; m++) {
    const mv = ops[m];
    if (mv.o !== "move" || !mv.echo) continue;
    if (mv.was) {
      const n = ops.findIndex(
        (o, x) => x > m && o.o === "set" && o.item?.id === mv.was?.id && o.prev?.id === mv.echo?.id && sameLoc(o.at, mv.from),
      );
      if (n < 0 || !clear(m, n, mv.from, mv.to)) continue;
      const [a, b] = order(mv.from, mv.to);
      ops.splice(n, 1);
      ops[m] = { o: "swap", a, b };
      continue;
    }
    // mv is a lift: slot A → local
    const n = ops.findIndex((o, x) => x > m && o.o === "move" && sameLoc(o.to, mv.from) && o.was?.id === mv.echo?.id && !!o.echo);
    const fill = ops[n];
    if (n < 0 || fill.o !== "move") continue;
    const q = ops.findIndex(
      (o, x) => x > n && o.o === "move" && sameLoc(o.from, mv.to) && sameLoc(o.to, fill.from) && o.was?.id === fill.echo?.id,
    );
    if (q < 0 || !clear(m, n, mv.from, fill.from, mv.to) || !clear(n, q, mv.from, fill.from, mv.to)) continue;
    const [a, b] = order(mv.from, fill.from);
    ops.splice(q, 1);
    ops.splice(n, 1);
    ops[m] = { o: "swap", a, b };
  }
}
