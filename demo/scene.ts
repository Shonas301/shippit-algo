import { own } from "../src/bag";
import type { Loc, Op, Snapshot, SpanInst, Step, Struct, StructId, Trace, Val } from "../src/contract";
import { graphView, type GraphView, type Lens } from "./graph-scene";

/**
 * Pure view-model builder converting a store snapshot, trace metadata, and the
 * current step into drawable {@link Scene} data. Contains no DOM access so it
 * can be unit-tested directly.
 */

export type Slot = { k: number; id: string; v: Val; label: string; echo: boolean; read: boolean; written: boolean };
// origin: the parent slot a slice was cut from, so the row can sit under it
export type Row = { s: StructId; label: string; slots: Slot[]; parent: StructId | null; origin: number; depth: number };
// over: the slot the held item left, if its seq is still there
export type Held = { id: string; v: Val; label: string; name: string; frame: StructId; over: { s: StructId; k: number } | null };
// the item a role names: under its seq slot, or held by a frame's local (s the frame, k the local)
export type Role = { name: string; id: string; s: StructId; k: number | string; held: boolean; live: boolean };
export type Region = { name: string; s: StructId; from: number; to: number; live: boolean };
export type TreeNode = {
  id: string;
  label: string;
  sub: string;
  x: number; // in-order index
  y: number; // depth
  detached: boolean;
  read: boolean;
  written: boolean;
  tags: string[];
};
export type Edge = { key: string; from: string; to: string; side: string; written: boolean };
export type Tree = { s: StructId; nodes: TreeNode[]; edges: Edge[]; roots: { name: string; to: string }[]; width: number; depth: number; split: number };
export type Local = { name: string; text: string; held: boolean };
export type Frame = { id: number; frame: StructId; name: string; locals: Local[]; current: boolean };
export type Scene = {
  rows: Row[];
  held: Held[];
  roles: Role[];
  regions: Region[];
  tree: Tree | null;
  graph: GraphView | null;
  stack: Frame[];
};

type Ref = { $ref: Loc };
type Span = { $range: { s: StructId; from: number; to: number } };

const isRef = (v: Val | undefined): v is Ref => typeof v === "object" && v !== null && "$ref" in v;
const isRange = (v: Val | undefined): v is Span => typeof v === "object" && v !== null && "$range" in v;
const isItem = (v: Val | undefined): v is { $item: string } => typeof v === "object" && v !== null && "$item" in v;
const isRec = (v: Val | undefined): v is { $rec: Record<string, Val> } => typeof v === "object" && v !== null && "$rec" in v;
const num = (id: string): number => Number(id.replace(/\D+/g, "")) || 0;

/** Formats any trace {@link Val} into a compact human-readable label for the stage and call stack. */
export function valText(v: Val | undefined): string {
  if (v === undefined) return "";
  if (v === null) return "null";
  if (typeof v !== "object") return String(v);
  if ("$ref" in v) {
    const { s, k, f } = v.$ref;
    if (k === undefined) return `→ ${s}`;
    return typeof k === "string" ? `→ ${k}${f ? "." + f : ""}` : `→ ${s}[${k}]`;
  }
  if ("$range" in v) return `${v.$range.s}[${v.$range.from}..${v.$range.to})`;
  if ("$item" in v) return `item ${v.$item}`;
  // fields in order: a queue entry { v, d } reads "B 4". a record inside one is bracketed
  if (isRec(v)) return Object.values(v.$rec).map((f) => (isRec(f) ? `(${valText(f)})` : valText(f))).join(" ");
  return `‹${v.$opaque}›`;
}

// ---- which structures are bookkeeping, and which steps change what the stage shows

/** Returns the structure ids (`frame<n>` and `anno:<id>`) that represent internal call-stack bookkeeping. */
export function bookkeeping(trace: Trace): Set<StructId> {
  return new Set(trace.spans.flatMap((sp) => [sp.frame, `anno:${sp.id}`]));
}

function opStructs(o: Op): StructId[] {
  if (o.o === "new" || o.o === "drop") return [o.s];
  if (o.o === "swap") return [o.a.s, o.b.s];
  if (o.o === "move") return [o.from.s, o.to.s];
  return [o.at.s];
}

const opLocs = (o: Op): Loc[] => (o.o === "move" ? [o.from, o.to] : o.o === "swap" ? [o.a, o.b] : "at" in o ? [o.at] : []);

// a stop in "changes" mode: a caption, or an op on a seq or the nodes
export function isChange(step: Step, skip: Set<StructId>): boolean {
  return !!step.note || step.ops.some((o) => opStructs(o).some((s) => !skip.has(s)));
}

// player positions to stop at: the start, after each change, and always the end
export function stops(trace: Trace, every: boolean): number[] {
  const skip = bookkeeping(trace);
  const out = [0];
  trace.steps.forEach((st, i) => {
    if (every || isChange(st, skip)) out.push(i + 1);
  });
  if (out[out.length - 1] !== trace.steps.length) out.push(trace.steps.length);
  return out;
}

export function nextStop(at: number[], pos: number): number {
  return at.find((p) => p > pos) ?? at[at.length - 1];
}

export function prevStop(at: number[], pos: number): number {
  for (let i = at.length - 1; i >= 0; i--) if (at[i] < pos) return at[i];
  return 0;
}

// ---- the code panel

// the step's own range, and its function's. enter and exit mark only the first or last line of the function
export function codeMarks(trace: Trace, step: Step | null): { fn: [number, number] | null; cur: [number, number] | null } {
  if (!step) return { fn: null, cur: null };
  const text = trace.source.files[0]?.text ?? "";
  const range = (id: number): [number, number] | null => {
    const r = trace.source.ranges.find((x) => x.id === id);
    return r ? [r.start, r.end] : null;
  };
  const inst = trace.spans[step.span];
  const def = inst ? trace.source.spans.find((d) => d.id === inst.def) : undefined;
  const fn = def ? range(def.range) : null;
  let cur = range(step.at);
  if (cur && (step.kind === "enter" || step.kind === "exit")) {
    const [a, b] = cur;
    if (step.kind === "enter") {
      const nl = text.indexOf("\n", a);
      cur = [a, nl < 0 || nl > b ? b : nl];
    } else {
      cur = [text.lastIndexOf("\n", b - 1) + 1, b];
    }
  }
  return { fn, cur };
}

export function caption(trace: Trace, step: Step | null): { text: string; result: boolean | null } {
  if (!step) return { text: "", result: null };
  const result = step.kind === "test" && step.result !== undefined ? step.result : null;
  if (step.note) return { text: step.note, result };
  const inst = trace.spans[step.span];
  const name = inst ? (trace.source.spans.find((d) => d.id === inst.def)?.name ?? "?") : "?";
  if (step.kind === "enter") return { text: `call ${name}(${inst.args.map(valText).join(", ")})`, result };
  if (step.kind === "exit") return { text: `return from ${name}`, result };
  return { text: "", result };
}

// ---- the stage

const locKey = (l: Loc): string => `${l.s}|${l.k ?? ""}`;

/** Returns the numeric magnitude used for a bar's height: the number itself, or `v.$rec[sizeField]`. */
export function sizeOf(v: Val, sizeField?: string): number | null {
  if (typeof v === "number") return v;
  const f = sizeField && isRec(v) ? v.$rec[sizeField] : undefined;
  return typeof f === "number" ? f : null;
}

/** Builds the complete drawable {@link Scene} for a snapshot and optional current step / graph lens. */
export function scene(snap: Snapshot, trace: Trace, step: Step | null, lens?: Lens): Scene {
  const reads = new Set((step?.reads ?? []).map(locKey));
  const writes = new Set([...(step?.writes ?? []), ...(step?.ops ?? []).flatMap(opLocs)].map(locKey));
  const fieldWrites = new Set((step?.writes ?? []).map((l) => `${l.s}|${l.k ?? ""}|${l.f ?? ""}`));

  // live frames are a chain, so creation order is stack order
  const live: SpanInst[] = trace.spans.filter((sp) => snap[sp.frame]?.shape === "vars");
  const top = live[live.length - 1];

  const rows = buildRows(snap, live, reads, writes);
  const held = buildHeld(snap, live);
  const { roles, regions } = buildAnnotations(snap, live, top);
  const tree = buildTree(snap, top, reads, writes, fieldWrites);
  const stack = buildStack(snap, trace, live, top);
  const graph = lens ? graphView(snap, live, step, lens) : null;
  return { rows, held, roles, regions, tree, graph, stack };
}

function varsOf(snap: Snapshot, s: StructId): Extract<Struct, { shape: "vars" }> | null {
  const st = own(snap, s);
  return st?.shape === "vars" ? st : null;
}

function buildRows(snap: Snapshot, live: SpanInst[], reads: Set<string>, writes: Set<string>): Row[] {
  const names = new Map<StructId, string[]>();
  for (const sp of live) {
    for (const [name, v] of Object.entries(varsOf(snap, sp.frame)?.vals ?? {})) {
      if (!isRef(v) || v.$ref.k !== undefined) continue;
      const got = names.get(v.$ref.s) ?? [];
      if (!got.includes(name)) got.push(name);
      names.set(v.$ref.s, got);
    }
  }
  const rows: Row[] = [];
  for (const [s, st] of Object.entries(snap)) {
    if (st.shape !== "seq") continue;
    const o = st.from && own(snap, st.from.s) ? st.from : null;
    rows.push({
      s,
      label: names.get(s)?.join(" / ") ?? s,
      parent: o ? o.s : null,
      origin: o ? (o.k as number) : 0,
      depth: 0,
      slots: st.items.map((it, k) => ({
        k,
        id: it.id,
        v: it.v,
        label: valText(it.v),
        echo: !!it.echo,
        read: reads.has(`${s}|${k}`),
        written: writes.has(`${s}|${k}`),
      })),
    });
  }
  const byId = new Map(rows.map((r) => [r.s, r]));
  const depthOf = (r: Row, seen = new Set<StructId>()): number => {
    if (!r.parent || seen.has(r.s)) return 0;
    seen.add(r.s);
    const p = byId.get(r.parent);
    return p ? depthOf(p, seen) + 1 : 0;
  };
  for (const r of rows) r.depth = depthOf(r);
  rows.sort((x, y) => x.depth - y.depth || x.origin - y.origin || num(x.s) - num(y.s));
  return rows;
}

// held items hover over the slot each left, if that seq is still in the snapshot
function buildHeld(snap: Snapshot, live: SpanInst[]): Held[] {
  return live.flatMap((sp) =>
    Object.entries(varsOf(snap, sp.frame)?.held ?? {}).map(([name, it]) => ({
      id: it.id,
      v: it.v,
      label: valText(it.v),
      name,
      frame: sp.frame,
      over: own(snap, it.from.s)?.shape === "seq" ? { s: it.from.s, k: it.from.k as number } : null,
    })),
  );
}

// one annotation per name, deepest frame wins. a role whose item vanished is dropped
function buildAnnotations(snap: Snapshot, live: SpanInst[], top: SpanInst | undefined): { roles: Role[]; regions: Region[] } {
  const where = (id: string): { s: StructId; k: number | string; held: boolean } | null => {
    for (const [s, st] of Object.entries(snap)) {
      if (st.shape !== "seq") continue;
      const k = st.items.findIndex((it) => it.id === id);
      if (k >= 0) return { s, k, held: false };
    }
    for (const sp of live) {
      const name = Object.entries(varsOf(snap, sp.frame)?.held ?? {}).find(([, it]) => it.id === id)?.[0];
      if (name !== undefined) return { s: sp.frame, k: name, held: true };
    }
    return null;
  };
  const roles = new Map<string, Role>();
  const regions = new Map<string, Region>();
  for (const sp of live) {
    const an = varsOf(snap, `anno:${sp.id}`);
    if (!an) continue;
    const isTop = sp === top;
    for (const [name, v] of Object.entries(an.vals)) {
      if (isItem(v)) {
        const at = where(v.$item);
        if (at) roles.set(name, { name, id: v.$item, ...at, live: isTop });
        else roles.delete(name);
      } else if (isRange(v)) {
        // clamped to its seq: a heap's children can name slots past the end
        const st = own(snap, v.$range.s);
        const len = st?.shape === "seq" ? st.items.length : Infinity;
        const clamp = (n: number): number => Math.max(0, Math.min(n, len));
        regions.set(name, { name, s: v.$range.s, from: clamp(v.$range.from), to: clamp(v.$range.to), live: isTop });
      }
    }
  }
  return { roles: [...roles.values()], regions: [...regions.values()] };
}

function buildTree(
  snap: Snapshot,
  top: SpanInst | undefined,
  reads: Set<string>,
  writes: Set<string>,
  fieldWrites: Set<string>,
): Tree | null {
  for (const [s, st] of Object.entries(snap)) {
    if (st.shape !== "nodes") continue;
    const tags = Object.entries(top ? (varsOf(snap, top.frame)?.vals ?? {}) : {}).flatMap(([n, v]) =>
      isRef(v) && v.$ref.s === s && typeof v.$ref.k === "string" ? [[v.$ref.k, n] as const] : [],
    );
    return layoutTree(s, st, { reads, fieldWrites, writes, tags });
  }
  return null;
}

function buildStack(snap: Snapshot, trace: Trace, live: SpanInst[], top: SpanInst | undefined): Frame[] {
  return live.map((sp) => {
    const fr = varsOf(snap, sp.frame);
    const hold = fr?.held ?? {};
    return {
      id: sp.id,
      frame: sp.frame,
      name: trace.source.spans.find((d) => d.id === sp.def)?.name ?? `span ${sp.def}`,
      current: sp === top,
      locals: Object.entries(fr?.vals ?? {}).map(([name, v]) => ({ name, text: valText(v), held: Object.hasOwn(hold, name) })),
    };
  });
}

type TreeCtx = {
  reads: Set<string>;
  writes: Set<string>;
  fieldWrites: Set<string>;
  tags: (readonly [string, string])[];
};

/**
 * Computes a deterministic tree layout from a `nodes` structure:
 * `x` is in-order traversal index, `y` is depth. A `visited` set keeps
 * mid-rotation cycles finite; nodes unreachable from roots are placed to the
 * right of `split` in a detached column.
 */
export function layoutTree(s: StructId, st: Extract<Struct, { shape: "nodes" }>, ctx: TreeCtx): Tree {
  const els = st.els;
  const refTo = (v: Val | undefined): string | null =>
    isRef(v) && v.$ref.s === s && typeof v.$ref.k === "string" && Object.hasOwn(els, v.$ref.k) ? v.$ref.k : null;
  const ids = Object.keys(els).sort((a, b) => num(a) - num(b));
  const isNode = (id: string): boolean => "left" in els[id].f || "right" in els[id].f;
  const nodeIds = ids.filter(isNode);

  const roots = ids
    .filter((id) => !isNode(id))
    .flatMap((id) => Object.entries(els[id].f).flatMap(([name, v]) => (refTo(v) ? [{ name, to: refTo(v) as string }] : [])));

  const seen = new Set<string>();
  const placed = new Map<string, { x: number; y: number; detached: boolean }>();
  let x = 0;
  let depth = 0;
  const walk = (id: string | null, y: number, detached: boolean): void => {
    if (!id || seen.has(id) || !isNode(id)) return;
    seen.add(id);
    walk(refTo(els[id].f.left), y + 1, detached);
    placed.set(id, { x: x++, y, detached });
    depth = Math.max(depth, y);
    walk(refTo(els[id].f.right), y + 1, detached);
  };
  for (const r of roots) walk(r.to, 0, false);
  const split = x;

  // detached: start from nodes no other detached node points at, then anything left (a cycle)
  const rest = nodeIds.filter((id) => !seen.has(id));
  const pointed = new Set(rest.flatMap((id) => [refTo(els[id].f.left), refTo(els[id].f.right)]).filter((v) => v !== null));
  if (rest.length && split > 0) x++;
  for (const id of [...rest.filter((i) => !pointed.has(i)), ...rest]) walk(id, 0, true);

  const tags = new Map<string, string[]>();
  for (const [id, name] of ctx.tags) tags.set(id, [...(tags.get(id) ?? []), name]);

  const nodes: TreeNode[] = nodeIds.map((id) => {
    const f = els[id].f;
    const p = placed.get(id) ?? { x: x++, y: 0, detached: true };
    return {
      id,
      label: "key" in f ? valText(f.key) : id,
      sub: "height" in f ? `h${valText(f.height)}` : "",
      ...p,
      read: ctx.reads.has(`${s}|${id}`),
      written: ctx.writes.has(`${s}|${id}`),
      tags: tags.get(id) ?? [],
    };
  });
  const edges: Edge[] = nodeIds.flatMap((id) =>
    ["left", "right"].flatMap((side) => {
      const to = refTo(els[id].f[side]);
      return to && isNode(to) ? [{ key: `${id}.${side}`, from: id, to, side, written: ctx.fieldWrites.has(`${s}|${id}|${side}`) }] : [];
    }),
  );
  return { s, nodes, edges, roots, width: x, depth, split };
}
