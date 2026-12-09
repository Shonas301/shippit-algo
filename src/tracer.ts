import type { Item, Loc, Op, Snapshot, SpanDef, SpanInst, Step, StructId, Val } from "./contract";
import { Store, type Plain } from "./store";

export type AnnoDef = { name: string; get: () => Val | undefined };
export type Ctor = new (...args: never[]) => object;

type Open = { step: Step; r: Set<string>; w: Set<string>; reopened: boolean };
type Token = Item | null;
type Live = {
  inst: SpanInst;
  annos: AnnoDef[];
  anno: StructId | null;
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

  constructor(
    private defs: SpanDef[],
    private opts: { audit?: boolean } = {},
  ) {}

  // ---- structures

  seq<T>(name: string, values: T[]): T[] {
    if (this.store.structs[name]) throw new Error(`tracer: structure ${name} already exists`);
    const target = values.slice();
    this.store.structs[name] = {
      shape: "seq",
      items: target.map((v, i) => ({ id: `${name}:${i}`, v: this.encode(v) })),
    };
    return this.track(name, target);
  }

  new(cls: Ctor, args: unknown[]): object {
    const target = new (cls as unknown as new (...a: unknown[]) => Record<string, unknown>)(...args);
    if (!this.store.structs.nodes) this.emit({ o: "new", s: "nodes", shape: "nodes" });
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
    this.stack.push({ inst, annos: [], anno: null, resume: -1, pending: [], shadow: new Map(), owned: [] });
    this.open(this.def(def).range, "enter", false);
    this.emit({ o: "new", s: frame, shape: "vars" });
    for (const [name, v] of Object.entries(params)) {
      this.emit({ o: "set", at: { s: frame, k: name }, v: this.encode(v) });
    }
  }

  anno(defs: AnnoDef[]): void {
    const live = this.need();
    live.annos = defs;
    live.anno = `anno:${live.inst.id}`;
    this.emit({ o: "new", s: live.anno, shape: "vars" });
  }

  at(range: number, locals: Record<string, unknown>, fold = false, note?: () => string): void {
    this.need().pending.length = 0;
    this.tick++;
    this.diffLocals(locals);
    if (fold && this.cur) return;
    this.close();
    this.open(range, "stmt", false);
    if (note && this.cur) this.cur.step.note = this.quiet(note);
  }

  test<T>(_at: void, v: T): T {
    if (this.cur) {
      this.cur.step.kind = "test";
      this.cur.step.result = Boolean(v);
    }
    return v;
  }

  exit(def: number): void {
    this.tick++;
    this.close();
    const live = this.need();
    if (live.inst.def !== def) throw new Error(`tracer: exit of span ${def} while in ${live.inst.def}`);
    this.open(this.def(def).range, "exit", false);
    if (live.anno) this.emit({ o: "drop", s: live.anno, was: structuredClone(this.store.struct(live.anno)) });
    this.emit({ o: "drop", s: live.inst.frame, was: structuredClone(this.store.struct(live.inst.frame)) });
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

  slot(seq: object, k: number): Val {
    return { $ref: { s: this.locOf(seq).s, k } };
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

  // ---- one action

  begin(): Snapshot {
    if (this.stack.length) throw new Error("tracer: begin inside a running action");
    this.steps = [];
    this.spans = [];
    this.audits = [];
    this.tick = 0;
    return this.store.snapshot();
  }

  finish(): void {
    this.tick++;
    this.close();
  }

  // ---- the real structures, walked without the mirror

  real(): Plain {
    const out: Plain = {};
    for (const [s, t] of this.seqs) out[s] = t.map((v) => this.encode(v));
    if (this.nodes.size) {
      out.nodes = Object.fromEntries(
        [...this.nodes].map(([id, t]) => [id, { cls: t.constructor.name, f: this.fields(t) }]),
      );
    }
    return out;
  }

  encode(v: unknown): Val {
    if (v === null || v === undefined) return null;
    if (typeof v === "number" || typeof v === "string" || typeof v === "boolean") return v;
    if (typeof v === "object") {
      const loc = this.locs.get(v);
      if (loc) return { $ref: loc };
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

  private locOf(o: object): Loc {
    const loc = this.locs.get(o);
    if (!loc) throw new Error("tracer: an annotation names a value that is not tracked");
    return loc;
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
    this.fuse(c.step.ops);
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
    for (const [name, raw] of Object.entries(locals)) this.setIfChanged({ s: frame, k: name }, this.encode(raw));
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
      if (this.seqs.has(loc.s) || this.dead.has(loc.s)) continue; // seq writes were placed as they happened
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

  private alive(name: StructId): void {
    if (this.dead.has(name)) throw new Error(`tracer: seq ${name} was used after the frame that sliced it exited`);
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
    this.emit({ o: "new", s: name, shape: "seq" });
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
      const from = this.store.locate(tok.id);
      if (from && same(this.store.get(from), v)) {
        // move-on-write: the item leaves an echo of its value behind
        const echo: Item = { id: `${from.s}~${++this.echoes}`, v, echo: true };
        this.emit({ o: "move", from, to: at, was: structuredClone(cur), echo });
        return;
      }
      if (!from && same(tok.v, v)) {
        // the item was only held by a local; it comes back
        this.emit({ o: "set", at, v, was: cur.v, item: structuredClone(tok), prev: structuredClone(cur) });
        return;
      }
    }
    // no token, the item onto its own slot, or a stale token
    this.setIfChanged(at, v);
  }

  // a move, then the displaced item written into the slot it left, read as one swap
  private fuse(ops: Op[]): void {
    for (let m = 0; m < ops.length; m++) {
      const mv = ops[m];
      if (mv.o !== "move") continue;
      const n = ops.findIndex(
        (o, x) => x > m && o.o === "set" && o.item?.id === mv.was.id && o.prev?.id === mv.echo.id && sameLoc(o.at, mv.from),
      );
      if (n < 0 || ops.slice(m + 1, n).some((o) => touches(o, mv.from) || touches(o, mv.to))) continue;
      const [a, b] = [mv.from, mv.to].sort((x, y) => (x.s === y.s ? (x.k as number) - (y.k as number) : x.s < y.s ? -1 : 1));
      ops.splice(n, 1);
      ops[m] = { o: "swap", a, b };
    }
  }

  // only the closing step's own span. an exit step closes after its span is popped, so it evaluates none
  private evalAnnos(span: number): void {
    const live = this.top();
    if (!live || live.inst.id !== span || !live.anno) return;
    for (const def of live.annos) {
      const v = this.quiet(() => {
        try {
          return def.get();
        } catch (err) {
          // a thunk that names a local above its declaration throws; the annotation just isn't there yet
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
      if (v !== undefined) this.setIfChanged({ s: live.anno, k: def.name }, v);
    }
  }
}
