import type { Item, Snapshot, StructId, Trace, Val } from "../src/contract";
import { valText } from "./scene";

// pure helpers for the how-it-works page: everything it says about a trace is read off one, here

export type Range = { from: number; to: number };
export type FrameView = { name: string; locals: string };
export type SeqView = {
  items: Item[];
  frames: FrameView[]; // outermost first
  pivot: string | null; // the item id the innermost `pivot` role names
  active: Range | null;
  smaller: Range | null;
};

// 0-based line of a character offset
export const lineAt = (text: string, offset: number): number => text.slice(0, offset).split("\n").length - 1;

// frame struct -> the function it belongs to
export function frameNames(trace: Trace): Record<StructId, string> {
  const out: Record<StructId, string> = {};
  for (const sp of trace.spans) {
    const def = trace.source.spans.find((d) => d.id === sp.def);
    if (!def) throw new Error(`how: span ${sp.id} has no def ${sp.def}`);
    out[sp.frame] = def.name;
  }
  return out;
}

// frame12, anno:12 -> 12
const num = (s: string): number => Number(s.replace(/\D/g, ""));
const live = (snap: Snapshot, prefix: string): StructId[] =>
  Object.keys(snap)
    .filter((s) => s.startsWith(prefix))
    .sort((a, b) => num(a) - num(b));

const range = (v: Val | undefined): Range | null =>
  v && typeof v === "object" && "$range" in v ? { from: v.$range.from, to: v.$range.to } : null;

// what the page's stage and call stack draw for one seq at one position
export function seqView(snap: Snapshot, seq: StructId, names: Record<StructId, string>): SeqView {
  const st = snap[seq];
  if (!st || st.shape !== "seq") throw new Error(`how: ${seq} is not a seq in the snapshot`);
  const frames = live(snap, "frame").map((f) => {
    const s = snap[f];
    const vals = s.shape === "vars" ? s.vals : {};
    const locals = Object.entries(vals)
      .filter(([, v]) => !(v && typeof v === "object" && "$ref" in v))
      .map(([k, v]) => `${k}=${valText(v)}`)
      .join(" ");
    return { name: names[f] ?? f, locals };
  });
  const annos = live(snap, "anno:").map((a) => {
    const s = snap[a];
    return s.shape === "vars" ? s.vals : {};
  });
  const top = annos[annos.length - 1] ?? {};
  const pv = top.pivot;
  const active = [...annos].reverse().map((a) => range(a.active)).find(Boolean) ?? null;
  return {
    items: st.items,
    frames,
    pivot: pv && typeof pv === "object" && "$item" in pv ? pv.$item : null,
    active,
    smaller: range(top.smaller),
  };
}

// the instrumented line that carries a destructuring swap whose caption starts with `starts`
export function instrumentedLine(code: string, starts: string): string {
  const line = code.split("\n").find((l) => l.includes(`\`${starts}`) && l.includes("$.xt("));
  if (!line) throw new Error(`how: no instrumented swap captioned "${starts}…" in the build`);
  return line.trim();
}

// a source line with a `@step` caption starting `starts`, and the line after it
export function sourcePair(source: string, starts: string): string {
  const lines = source.split("\n");
  const i = lines.findIndex((l) => l.includes(`@step "${starts}`));
  if (i < 0 || i + 1 >= lines.length) throw new Error(`how: no @step "${starts}…" in the source`);
  return [lines[i], lines[i + 1]].map((l) => l.trim()).join("\n");
}

// the trace's captions in order, with a test's result
export function captions(trace: Trace): { text: string; result: boolean | null }[] {
  return trace.steps
    .filter((s) => s.note)
    .map((s) => ({ text: s.note as string, result: s.kind === "test" && s.result !== undefined ? s.result : null }));
}
