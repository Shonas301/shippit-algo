import { cellOf, contour, idOf, MAX_COST, N } from "./terrain";
import type { View } from "./terrain-run";

/**
 * Draws the painted grid: the ground and its contours, and during a run the settled and
 * waiting cells. Turns strokes on it into cells.
 */

const NS = "http://www.w3.org/2000/svg";
const S = 60; // a cell
const M = 6; // room for the outer lines
const IN = 8; // a waiting cell's inset
const LABEL = 5; // every fifth line is heavy and carries its distance

// focus: the cell being worked on. touched: the ones the step reads or writes
export type Marks = { focus: string | null; touched: string[] };

const el = (tag: string, attrs: Record<string, string | number>, text = ""): SVGElement => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (text) e.textContent = text;
  return e;
};
const corner = (i: number): { x: number; y: number } => ({ x: (i % N) * S, y: Math.floor(i / N) * S });
const box = (i: number, inset: number, cls: string): SVGElement => {
  const { x, y } = corner(i);
  return el("rect", { x: x + inset, y: y + inset, width: S - 2 * inset, height: S - 2 * inset, class: cls });
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export const shade = (cost: number): string => {
  const t = (cost - 1) / (MAX_COST - 1);
  return `rgb(${[[16, 104], [25, 122], [44, 166]].map(([a, b]) => Math.round(a + t * (b - a))).join(" ")})`;
};

export class TerrainMap {
  private ground: SVGElement;
  private settled: SVGElement;
  private lines: SVGElement;
  private cells: SVGElement;

  // stroke: the cells a stroke crossed since the last event. done: the pointer is up. over: the cell under the pointer
  constructor(
    private svg: SVGSVGElement,
    private on: { stroke: (cells: number[]) => void; done: () => void; over: (cell: number) => void },
  ) {
    svg.setAttribute("viewBox", `${-M} ${-M} ${N * S + 2 * M} ${N * S + 2 * M}`);
    // the queue goes over the lines, which would hatch it
    [this.ground, this.settled, this.lines, this.cells] = Array.from({ length: 4 }, () => svg.appendChild(el("g", {})));
    this.listen();
  }

  private listen(): void {
    let last: { x: number; y: number } | null = null;
    const at = (e: PointerEvent): { x: number; y: number } => {
      const m = this.svg.getScreenCTM();
      if (!m) throw new Error("map: not on the page");
      const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
      return { x: p.x / S, y: p.y / S };
    };
    const cell = (x: number, y: number): number | null =>
      x < 0 || y < 0 || x >= N || y >= N ? null : Math.floor(y) * N + Math.floor(x);
    const stroke = (e: PointerEvent): void => {
      const to = at(e);
      const from = last ?? to;
      last = to;
      // a fast drag skips cells between events: walk the line
      const n = Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) * 4) || 1;
      const hit = new Set<number>();
      for (let k = 0; k <= n; k++) {
        const i = cell(from.x + ((to.x - from.x) * k) / n, from.y + ((to.y - from.y) * k) / n);
        if (i !== null) hit.add(i);
      }
      if (hit.size) this.on.stroke([...hit]);
    };
    this.svg.addEventListener("pointerdown", (e) => {
      // a second finger or another button isn't a brush
      if (!e.isPrimary || e.button !== 0) return;
      this.svg.setPointerCapture(e.pointerId);
      last = null;
      stroke(e);
      last = at(e);
    });
    this.svg.addEventListener("pointermove", (e) => {
      if (!e.isPrimary) return;
      if (last) stroke(e);
      const p = at(e);
      const i = cell(p.x, p.y);
      if (i !== null) this.on.over(i);
    });
    const up = (e: PointerEvent): void => {
      if (!e.isPrimary || !last) return;
      last = null;
      this.on.done();
    };
    this.svg.addEventListener("pointerup", up);
    this.svg.addEventListener("pointercancel", up);
  }

  /** The ground, its contours and the source. Only a change to one of them needs it. */
  land(cost: number[], dist: number[], from: string): void {
    this.ground.replaceChildren(
      ...cost.flatMap((c, i) => {
        const { x, y } = corner(i);
        const r = el("rect", { x, y, width: S, height: S, style: `fill: ${shade(c)}` });
        return c === 1 ? [r] : [r, el("text", { x: x + 4, y: y + 12, class: "cost" }, String(c))];
      }),
    );
    const far = Math.max(...dist);
    const lines: SVGElement[] = [];
    const labels: SVGElement[] = [];
    for (let l = 0; l < far; l++) {
      const segs = contour(dist, l);
      const heavy = l > 0 && l % LABEL === 0;
      const d = segs.map(([a, b, c, e]) => `M${(a * S).toFixed(1)} ${(b * S).toFixed(1)}L${(c * S).toFixed(1)} ${(e * S).toFixed(1)}`).join("");
      for (const cls of ["case", "line"]) lines.push(el("path", { d, class: `${cls} ${heavy ? "heavy" : "thin"}` }));
      if (!heavy || !segs.length) continue;
      const [a, b, c, e] = segs[Math.floor(segs.length / 2)];
      const lim = (v: number): number => clamp(v * S, 12, N * S - 12);
      labels.push(el("text", { x: lim((a + c) / 2), y: lim((b + e) / 2), class: "dist" }, String(l)));
    }
    const { x, y } = corner(cellOf(from));
    this.lines.replaceChildren(...lines, el("circle", { cx: x + S / 2, cy: y + S / 2, r: 9, class: "from" }), ...labels);
  }

  /** The run over it. A null view is the map alone, with every line. */
  draw(view: View, marks: Marks): void {
    this.svg.classList.toggle("running", view !== null);
    this.settled.replaceChildren(...(view?.settled ?? []).map((i) => box(i, 0, "settled")));
    const { focus, touched } = marks;
    this.cells.replaceChildren(
      ...(view?.waiting ?? []).flatMap(({ cell, left }) => {
        const { x, y } = corner(cell);
        return [box(cell, IN, "waiting"), el("text", { x: x + S / 2, y: y + S / 2, class: "left" }, String(left))];
      }),
      ...touched.filter((id) => id !== focus).map((id) => box(cellOf(id), 3, "touched")),
      ...(focus === null ? [] : [box(cellOf(focus), 3, "focus")]),
    );
    this.svg.setAttribute("aria-label", view ? `terrain: ${view.settled.length} of ${N * N} cells settled, ${view.waiting.length} waiting` : `terrain, ${idOf(0)} to ${idOf(N * N - 1)}, with contours of distance`);
  }
}
