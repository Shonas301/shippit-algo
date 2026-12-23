import type { Build, Step } from "../src/contract";
import type { Scene } from "./scene";

/**
 * Pure helpers for the annotated code pane: the algorithm as written, with the
 * directives the transform strips, and which of them are at work at a step.
 */

export type At = [number, number];
export type Mark = { at: At; cls: string };
// line: the 0-based source line. name: what a role or region is called on the stage
export type Note = { at: At; line: number; kind: string; name: string | null };

const starts = (text: string): number[] => {
  const out = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) out.push(i + 1);
  return out;
};

const lineOf = (from: number[], offset: number): number => {
  let n = 0;
  while (n + 1 < from.length && from[n + 1] <= offset) n++;
  return n;
};

// a stripped line is a prefix of the line it came from, so the column carries over
export function toSource(build: Build, offset: number): number {
  const shown = starts(build.display);
  const line = lineOf(shown, offset);
  return starts(build.source)[build.lines[line]] + offset - shown[line];
}

/** Every directive in the source: whole-line ones, and the ones trailing a statement. */
export function notes(build: Build): Note[] {
  const from = starts(build.source);
  const shown = new Map(build.lines.map((src, n) => [src, n]));
  const display = build.display.split("\n");
  return build.source.split("\n").flatMap((raw, line) => {
    const n = shown.get(line);
    const kept = n === undefined ? 0 : display[n].length;
    const rest = raw.slice(kept);
    if (!rest.trim()) return [];
    const a = from[line] + kept + rest.length - rest.trimStart().length;
    const m = /@(\w+)(?:\s+(\w+)\s*=)?/.exec(rest);
    if (!m) throw new Error(`annotated: line ${line + 1} was stripped but holds no directive`);
    return [{ at: [a, from[line] + raw.trimEnd().length] as At, line, kind: m[1], name: m[2] ?? null }];
  });
}

// the current frame's roles and regions that are on the stage. a graph keeps its roles on the vertices
export function drawnNames(sc: Scene): string[] {
  const tags = sc.graph?.vertices.flatMap((v) => v.tags) ?? [];
  return [...sc.roles, ...sc.regions, ...tags].filter((x) => x.live).map((x) => x.name);
}

/**
 * Marks for the annotated pane at a step. `marks` are the plain pane's, in
 * display offsets; `drawn` names the roles and regions the current frame has
 * on the stage.
 */
export function notedMarks(build: Build, step: Step | null, marks: { fn: At | null; cur: At | null }, drawn: string[]): Mark[] {
  const move = (r: At | null): At | null => r && [toSource(build, r[0]), toSource(build, r[1])];
  const fn = move(marks.fn);
  const cur = move(marks.cur);
  const all = notes(build);
  // the caption's own line: the nearest @step at or above the statement it captions
  const line = step?.note !== undefined && cur ? lineOf(starts(build.source), cur[0]) : -1;
  const fired = all.filter((n) => n.kind === "step" && n.line <= line).pop();
  const inFn = (n: Note): boolean => !!fn && n.at[0] >= fn[0] && n.at[1] <= fn[1];
  return [
    ...(fn ? [{ at: fn, cls: "fn" }] : []),
    ...(cur ? [{ at: cur, cls: "cur" }] : []),
    ...all.map((n) => {
      const on = n.name !== null && drawn.includes(n.name) && inFn(n);
      return { at: n.at, cls: n === fired ? "dir fired" : on ? "dir drawn" : "dir" };
    }),
  ];
}

/** Cuts `text` at every mark edge. a piece carries the classes of all the marks over it. */
export function segments(text: string, marks: Mark[]): { text: string; cls: string }[] {
  const cuts = [...new Set([0, text.length, ...marks.flatMap((m) => m.at)])].sort((a, b) => a - b);
  return cuts.slice(0, -1).map((a, i) => ({
    text: text.slice(a, cuts[i + 1]),
    cls: marks
      .filter((m) => a >= m.at[0] && cuts[i + 1] <= m.at[1])
      .map((m) => m.cls)
      .join(" "),
  }));
}

// what a beat or a cell stop marks in place of one statement: where a cell is queued, and where it settles
const PLAYS: [string, string][] = [["push(pq, { v: e.to, d })", "reach"], ["settled.add(top.v)", "settle"]];

/** The two lines a wave is made of, in display offsets. */
export function waveMarks(build: Build): Mark[] {
  return PLAYS.map(([line, cls]) => {
    const a = build.display.indexOf(line);
    if (a < 0 || build.display.indexOf(line, a + 1) >= 0) throw new Error(`annotated: ${build.name} should say ${line} once`);
    return { at: [a, a + line.length], cls };
  });
}
