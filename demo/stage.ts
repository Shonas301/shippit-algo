import type { Val } from "../src/contract";
import type { GraphView, VState } from "./graph-scene";
import { sizeOf, type Row, type Scene, type Tree } from "./scene";

/**
 * Keyed SVG renderer for the visualizer stage.
 *
 * Elements (bars, tree nodes/edges, graph vertices/edges) are keyed by id and
 * retained across draws so moves animate smoothly: sequence bars use CSS
 * `transform` transitions, tree nodes/edges run a short rAF tween so edges
 * stay pinned to their endpoints, and graph vertices sit at fixed positions.
 */

const NS = "http://www.w3.org/2000/svg";
const W = 680;
const REG = 40; // room above a row for region brackets
const NODE = 30;
const ROW_H = 64;
const GH = 300; // the graph's box
const GPAD = 48;
const VERT = 30;

type Pt = { x: number; y: number };
// bar: the tallest bar, 140 unless a scene wants a shorter row. size: the record field that sets a record's bar.
// slices: the run cuts slices at some point, so their line is kept from the start
type Opts = { vmin: number; vmax: number; lifts: boolean; slices?: boolean; bar?: number; size?: string };

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, parent?: Element): SVGElementTagNameMap[K] {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  parent?.appendChild(e);
  return e;
}

function text(parent: Element, x: number, y: number, s: string, cls = "", anchor = "middle"): SVGTextElement {
  const t = el("text", { x, y, "text-anchor": anchor, class: cls }, parent);
  t.textContent = s;
  return t;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const ease = (t: number): number => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

export class Stage {
  dur = 300;
  private deco: SVGGElement;
  private gedgeLayer: SVGGElement;
  private gvertLayer: SVGGElement;
  private itemLayer: SVGGElement;
  private edgeLayer: SVGGElement;
  private nodeLayer: SVGGElement;
  private items = new Map<string, SVGGElement>();
  private lastX = new Map<string, number>();
  private nodes = new Map<string, SVGGElement>();
  private edges = new Map<string, SVGPathElement>();
  private pos = new Map<string, Pt>();
  private gverts = new Map<string, SVGGElement>();
  private gedges = new Map<string, SVGPathElement>();
  private frame = 0;

  constructor(private svg: SVGSVGElement) {
    // the graph under everything, its vertices over its edge ends
    this.gedgeLayer = el("g", {}, svg);
    this.gvertLayer = el("g", {}, svg);
    this.deco = el("g", {}, svg);
    this.edgeLayer = el("g", {}, svg);
    this.itemLayer = el("g", {}, svg);
    this.nodeLayer = el("g", {}, svg);
  }

  /** Clears every keyed SVG element and cancels pending tweens (used when starting a new session). */
  reset(): void {
    cancelAnimationFrame(this.frame);
    for (const g of [this.deco, this.gedgeLayer, this.gvertLayer, this.itemLayer, this.edgeLayer, this.nodeLayer]) g.replaceChildren();
    this.items.clear();
    this.lastX.clear();
    this.nodes.clear();
    this.edges.clear();
    this.pos.clear();
    this.gverts.clear();
    this.gedges.clear();
  }

  /** Renders the graph (if present), sequence rows/annotations, and tree (if present), sizing the SVG viewBox. */
  draw(sc: Scene, opts: Opts): void {
    this.deco.replaceChildren();
    let h = sc.graph ? this.drawGraph(sc.graph) : this.clearGraph();
    h = this.drawRows(sc, opts, h);
    if (sc.tree) h = this.drawTree(sc.tree, h);
    this.svg.setAttribute("viewBox", `0 0 ${W} ${Math.max(h, 200)}`);
  }

  // ---- graph

  private clearGraph(): number {
    for (const m of [this.gverts, this.gedges]) {
      for (const e of m.values()) e.remove();
      m.clear();
    }
    return 0;
  }

  // one scale for both axes, so a map keeps its shape
  private drawGraph(g: GraphView): number {
    const xs = g.vertices.map((v) => v.x);
    const ys = g.vertices.map((v) => v.y);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const k = Math.min((W - 2 * GPAD) / (x1 - x0 || 1), (GH - 2 * GPAD) / (y1 - y0 || 1));
    const ox = (W - (x1 - x0) * k) / 2;
    const oy = (GH - (y1 - y0) * k) / 2;
    const at = new Map<string, Pt>(g.vertices.map((v) => [v.id, { x: ox + (v.x - x0) * k, y: oy + (v.y - y0) * k }]));

    const keepE = new Set<string>();
    for (const e of g.edges) {
      const a = at.get(e.from);
      const b = at.get(e.to);
      if (!a || !b) continue;
      keepE.add(e.id);
      let p = this.gedges.get(e.id);
      if (!p) {
        p = el("path", {}, this.gedgeLayer);
        this.gedges.set(e.id, p);
      }
      p.setAttribute("d", `M ${a.x} ${a.y} L ${b.x} ${b.y}`);
      p.setAttribute("class", `gedge${e.tree ? " tree" : ""}${e.read ? " read" : ""}`);
      // the length, a little off the middle along the edge's normal, on the side away from a vertex's distance
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const nx = -(b.y - a.y) / len;
      const ny = (b.x - a.x) / len;
      text(this.deco, (a.x + b.x) / 2 - nx * 11, (a.y + b.y) / 2 - ny * 11 + 4, e.label, `glen${e.read ? " live" : e.tree ? "" : " dimtext"}`);
    }
    this.prune(this.gedges, keepE);

    const keepV = new Set<string>();
    for (const v of g.vertices) {
      const p = at.get(v.id) as Pt;
      keepV.add(v.id);
      let n = this.gverts.get(v.id);
      if (!n) {
        n = this.vertexGlyph(VERT, this.gvertLayer);
        el("text", { class: "key", "text-anchor": "middle", y: 5 }, n);
        el("text", { class: "dist", "text-anchor": "start", x: VERT / 2 + 5, y: VERT / 2 }, n);
        el("text", { class: "tags lbl", "text-anchor": "middle", y: -VERT / 2 - 6 }, n);
        this.gverts.set(v.id, n);
      }
      const [, , key, dist, tags] = Array.from(n.children) as SVGTextElement[];
      key.textContent = v.id;
      dist.textContent = v.dist === "" ? "∞" : v.dist;
      tags.textContent = v.tags.map((t) => t.name).join(" · ");
      tags.classList.toggle("live", v.tags.some((t) => t.live));
      n.setAttribute("class", `vertex ${v.state}${v.read ? " read" : ""}${v.written ? " written" : ""}`);
      n.setAttribute("transform", `translate(${p.x} ${p.y})`);
    }
    this.prune(this.gverts, keepV);

    // the legend: each word beside a small vertex in that state
    let lx = GPAD;
    for (const st of ["unseen", "frontier", "settled"] as VState[]) {
      const sw = this.vertexGlyph(12, this.deco);
      sw.setAttribute("class", `vertex ${st}`);
      sw.setAttribute("transform", `translate(${lx + 6} ${GH - 10})`);
      text(this.deco, lx + 18, GH - 6, st, "lbl dimtext", "start");
      lx += 110;
    }
    return GH;
  }

  // a frame and an inner frame: the states differ by which of the two show and how they're filled
  private vertexGlyph(size: number, parent: Element): SVGGElement {
    const n = el("g", {}, parent);
    el("rect", { class: "outer", x: -size / 2, y: -size / 2, width: size, height: size }, n);
    const d = size > 20 ? 3 : 2;
    el("rect", { class: "inner", x: -size / 2 + d, y: -size / 2 + d, width: size - 2 * d, height: size - 2 * d }, n);
    return n;
  }

  // ---- seqs

  // top: where the rows start, under a graph if there is one
  private drawRows(sc: Scene, opts: Opts, top = 0): number {
    const HB = opts.bar ?? 140;
    const PITCH = HB + REG + 76; // one row line to the next
    const keep = new Set<string>();
    const lift = opts.lifts ? HB + 44 : 0;
    if (!sc.rows.length) {
      this.prune(this.items, keep, this.lastX);
      // under a graph, keep the room one row takes: the graph stays put when its queue appears
      return top ? top + 16 + REG + lift + HB + 72 : top;
    }
    const roots = sc.rows.filter((r) => !r.parent);
    const lineOf = (r: Row): number => (r.parent ? roots.length + r.depth - 1 : roots.indexOf(r));
    const lines = Math.max(...sc.rows.map(lineOf), opts.slices ? roots.length : 0) + 1;
    const cols = Math.max(1, ...roots.map((r) => r.slots.length));
    const slotW = clamp((W - 80) / cols, 14, 64);
    const x0 = (W - cols * slotW) / 2;
    const base0 = top + 16 + REG + lift + HB;
    const baseOf = (line: number): number => base0 + line * PITCH;

    // a row starts at its parent's x plus its origin slot
    const xs = new Map<string, number>();
    const rowX = (r: Row): number => {
      const hit = xs.get(r.s);
      if (hit !== undefined) return hit;
      const p = r.parent ? sc.rows.find((q) => q.s === r.parent) : undefined;
      const x = p && p !== r ? rowX(p) + r.origin * slotW : x0;
      xs.set(r.s, x);
      return x;
    };
    const height = (v: Val): number => {
      const n = sizeOf(v, opts.size);
      if (n === null) return HB / 2;
      const span = opts.vmax - opts.vmin || 1;
      return 8 + ((n - opts.vmin) / span) * (HB - 8);
    };
    const bw = Math.max(6, slotW - Math.min(10, slotW * 0.25));

    for (const r of sc.rows) {
      const x = rowX(r);
      const b = baseOf(lineOf(r));
      const end = x + r.slots.length * slotW;
      el("path", { d: `M ${x} ${b + 1.5} H ${Math.max(end, x + slotW / 2)}`, class: "line dim" }, this.deco);
      text(this.deco, x, b + 50, r.label === r.s ? r.s : `${r.label}  ·  ${r.s}`, "lbl dimtext", "start");
      for (const sl of r.slots) {
        const cx = x + sl.k * slotW + slotW / 2;
        if (!r.parent) text(this.deco, cx, b + 32, String(sl.k), "dimtext");
        this.item(sl.id, sl.label, height(sl.v), bw, cx, b, {
          echo: sl.echo,
          read: sl.read,
          written: sl.written,
          held: false,
        });
        keep.add(sl.id);
      }
    }

    this.drawAnnotations(sc, { roots, rowX, baseOf, lineOf, slotW, x0, hb: HB, bw, height, keep });
    this.prune(this.items, keep, this.lastX);
    return baseOf(lines - 1) + 72;
  }

  /** Draws region brackets, lifted held items hovering over their origin slot, and role markers. */
  private drawAnnotations(
    sc: Scene,
    ctx: {
      roots: Row[];
      rowX: (r: Row) => number;
      baseOf: (line: number) => number;
      lineOf: (r: Row) => number;
      slotW: number;
      x0: number;
      hb: number;
      bw: number;
      height: (v: Val) => number;
      keep: Set<string>;
    },
  ): void {
    const { roots, rowX, baseOf, lineOf, slotW, x0, hb, bw, height, keep } = ctx;
    const regionsOn = new Map<string, number>();
    for (const rg of sc.regions) {
      const r = sc.rows.find((q) => q.s === rg.s);
      if (!r) continue;
      const i = regionsOn.get(r.s) ?? 0;
      regionsOn.set(r.s, i + 1);
      const x = rowX(r);
      const y = baseOf(lineOf(r)) - hb - 12 - i * 16;
      const a = x + rg.from * slotW + 2;
      const z = Math.max(a + 4, x + rg.to * slotW - 2);
      const cls = rg.live ? "line live" : "line";
      el("path", { d: `M ${a} ${y + 6} V ${y} H ${z} V ${y + 6}`, class: cls }, this.deco);
      text(this.deco, a + 2, y - 4, `${rg.name} [${rg.from}..${rg.to})`, `lbl${rg.live ? " live" : ""}`, "start");
    }
    // held items hover over the slot they left, lifted out of the row
    const lifted = new Map<string, Pt>();
    for (const hd of sc.held) {
      const r = hd.over ? sc.rows.find((q) => q.s === hd.over?.s) : roots[0];
      const line = r ? lineOf(r) : 0;
      const cx = hd.over && r ? rowX(r) + hd.over.k * slotW + slotW / 2 : (this.lastX.get(hd.id) ?? x0 + slotW / 2);
      const b = baseOf(line) - hb - REG + 4;
      this.item(hd.id, hd.label, height(hd.v), bw, cx, b, { echo: false, read: false, written: true, held: true }, hd.name);
      keep.add(hd.id);
      lifted.set(hd.id, { x: cx, y: b });
    }
    for (const ro of sc.roles) {
      const cls = `lbl${ro.live ? " live" : ""}`;
      if (ro.held) {
        // beside the lifted bar
        const p = lifted.get(ro.id);
        if (p) text(this.deco, p.x + bw / 2 + 4, p.y - 4, ro.name, cls, "start");
        continue;
      }
      const r = sc.rows.find((q) => q.s === ro.s);
      if (!r || typeof ro.k !== "number") continue;
      const cx = rowX(r) + ro.k * slotW + slotW / 2;
      const b = baseOf(lineOf(r));
      el("path", { d: `M ${cx - 6} ${b + 38} H ${cx + 6} M ${cx} ${b + 38} V ${b + 34}`, class: ro.live ? "line live" : "line" }, this.deco);
      text(this.deco, cx, b + 64, ro.name, cls);
    }
  }

  private item(
    id: string,
    label: string,
    h: number,
    w: number,
    cx: number,
    base: number,
    flags: Record<"echo" | "read" | "written" | "held", boolean>,
    tag = "",
  ): void {
    let g = this.items.get(id);
    const fresh = !g;
    if (!g) {
      g = el("g", { class: "item" }, this.itemLayer);
      el("rect", { class: "ring" }, g);
      el("rect", { class: "bar" }, g);
      el("text", { class: "val", "text-anchor": "middle", y: 17 }, g);
      el("text", { class: "tag lbl", "text-anchor": "middle" }, g);
      this.items.set(id, g);
    }
    const [ring, bar, val, tg] = Array.from(g.children) as [SVGRectElement, SVGRectElement, SVGTextElement, SVGTextElement];
    for (const [k, v] of Object.entries({ x: -w / 2 - 3, y: -h - 3, width: w + 6, height: h + 6 })) ring.setAttribute(k, String(v));
    for (const [k, v] of Object.entries({ x: -w / 2, y: -h, width: w, height: h })) bar.setAttribute(k, String(v));
    val.textContent = label;
    tg.textContent = tag;
    tg.setAttribute("y", String(-h - 10));
    for (const [k, on] of Object.entries(flags)) g.classList.toggle(k, on);
    const t = `translate(${cx}px, ${base}px)`;
    if (fresh) {
      // place without a transition, then let later moves animate
      g.style.transition = "none";
      g.style.transform = t;
      void g.getBoundingClientRect();
      g.style.transition = "";
    } else {
      g.style.transform = t;
    }
    this.lastX.set(id, cx);
  }

  private prune<E extends Element>(m: Map<string, E>, keep: Set<string>, aux?: Map<string, unknown>): void {
    for (const [id, e] of m) {
      if (keep.has(id)) continue;
      e.remove();
      m.delete(id);
      aux?.delete(id);
    }
  }

  // ---- tree

  private drawTree(tree: Tree, top0: number): number {
    const colW = clamp((W - 80) / Math.max(tree.width, 1), 30, 64);
    const top = top0 + 70;
    const x0 = (W - tree.width * colW) / 2 + colW / 2;
    const at = (x: number, y: number): Pt => ({ x: x0 + x * colW, y: top + y * ROW_H });

    if (tree.split < tree.width) {
      // detached nodes start one column after the split; the rule sits in that gap
      const sx = x0 + tree.split * colW - (tree.split > 0 ? 0 : colW / 2);
      const bottom = top + (tree.depth + 1) * ROW_H;
      if (tree.split > 0) el("path", { d: `M ${sx} ${top - 30} V ${bottom - 20}`, class: "line dim", "stroke-dasharray": "4 4" }, this.deco);
      text(this.deco, sx + 8, top - 34, "detached", "lbl dimtext", "start");
    }
    if (!tree.nodes.length) text(this.deco, W / 2, top, "empty tree", "lbl dimtext");

    const target = new Map<string, Pt>();
    const keepN = new Set<string>();
    for (const n of tree.nodes) {
      target.set(n.id, at(n.x, n.y));
      keepN.add(n.id);
      let g = this.nodes.get(n.id);
      if (!g) {
        g = el("g", { class: "node" }, this.nodeLayer);
        el("rect", { x: -NODE / 2, y: -NODE / 2, width: NODE, height: NODE }, g);
        el("rect", { class: "inner", x: -NODE / 2 + 3, y: -NODE / 2 + 3, width: NODE - 6, height: NODE - 6 }, g);
        el("text", { class: "key", "text-anchor": "middle", y: 5 }, g);
        el("text", { class: "sub dimtext", "text-anchor": "start", x: NODE / 2 + 4, y: NODE / 2 }, g);
        el("text", { class: "tags lbl", "text-anchor": "middle", y: -NODE / 2 - 6 }, g);
        this.nodes.set(n.id, g);
      }
      const [, , key, sub, tags] = Array.from(g.children) as SVGTextElement[];
      key.textContent = n.label;
      sub.textContent = n.sub;
      // the tree's own pointers (root) read like locals on the node
      tags.textContent = [...tree.roots.filter((r) => r.to === n.id).map((r) => r.name), ...n.tags].join(" · ");
      g.classList.toggle("read", n.read);
      g.classList.toggle("written", n.written);
      g.classList.toggle("detached", n.detached);
      if (!this.pos.has(n.id)) this.pos.set(n.id, target.get(n.id) as Pt);
    }
    this.prune(this.nodes, keepN, this.pos);

    const keepE = new Set<string>();
    for (const e of tree.edges) {
      keepE.add(e.key);
      let p = this.edges.get(e.key);
      if (!p) {
        p = el("path", { class: "line" }, this.edgeLayer);
        this.edges.set(e.key, p);
      }
      p.dataset.from = e.from;
      p.dataset.to = e.to;
      p.setAttribute("class", `line${e.written ? " written" : ""}`);
      if (tree.nodes.find((n) => n.id === e.from)?.detached) p.setAttribute("stroke-dasharray", "4 3");
      else p.removeAttribute("stroke-dasharray");
    }
    this.prune(this.edges, keepE);
    this.tween(target);
    return top + (tree.depth + 1) * ROW_H + 30;
  }

  /** Interpolates tree node positions with ease-in-out and re-routes right-angle edges each frame. */
  private tween(target: Map<string, Pt>): void {
    cancelAnimationFrame(this.frame);
    const from = new Map(this.pos);
    const t0 = performance.now();
    const tick = (now: number): void => {
      const t = this.dur > 0 ? Math.min(1, (now - t0) / this.dur) : 1;
      const e = ease(t);
      for (const [id, to] of target) {
        const f = from.get(id) ?? to;
        const p = { x: f.x + (to.x - f.x) * e, y: f.y + (to.y - f.y) * e };
        this.pos.set(id, p);
        this.nodes.get(id)?.setAttribute("transform", `translate(${p.x} ${p.y})`);
      }
      for (const path of this.edges.values()) {
        const a = this.pos.get(path.dataset.from ?? "");
        const b = this.pos.get(path.dataset.to ?? "");
        if (!a || !b) continue;
        // right angles: down from the parent, across, down into the child
        const mid = (a.y + NODE / 2 + b.y - NODE / 2) / 2;
        path.setAttribute("d", `M ${a.x} ${a.y + NODE / 2} V ${mid} H ${b.x} V ${b.y - NODE / 2}`);
      }
      if (t < 1) this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }
}
