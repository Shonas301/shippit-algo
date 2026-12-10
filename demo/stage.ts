import type { Val } from "../src/contract";
import type { Row, Scene, Tree } from "./scene";

// the svg stage. items, nodes and edges are keyed by id and kept across draws so moves animate:
// bars by css transform transitions, the tree by a small tween so edges stay pinned to their nodes

const NS = "http://www.w3.org/2000/svg";
const W = 680;
const HB = 140; // tallest bar
const REG = 40; // room above a row for region brackets
const PITCH = HB + REG + 76; // one row line to the next
const NODE = 30;
const ROW_H = 64;

type Pt = { x: number; y: number };
type Opts = { vmin: number; vmax: number; lifts: boolean };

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
  private itemLayer: SVGGElement;
  private edgeLayer: SVGGElement;
  private nodeLayer: SVGGElement;
  private items = new Map<string, SVGGElement>();
  private lastX = new Map<string, number>();
  private nodes = new Map<string, SVGGElement>();
  private edges = new Map<string, SVGPathElement>();
  private pos = new Map<string, Pt>();
  private frame = 0;

  constructor(private svg: SVGSVGElement) {
    this.deco = el("g", {}, svg);
    this.edgeLayer = el("g", {}, svg);
    this.itemLayer = el("g", {}, svg);
    this.nodeLayer = el("g", {}, svg);
  }

  // forget every keyed element: a new session's ids mean nothing to the old ones
  reset(): void {
    cancelAnimationFrame(this.frame);
    for (const g of [this.deco, this.itemLayer, this.edgeLayer, this.nodeLayer]) g.replaceChildren();
    this.items.clear();
    this.lastX.clear();
    this.nodes.clear();
    this.edges.clear();
    this.pos.clear();
  }

  draw(sc: Scene, opts: Opts): void {
    this.deco.replaceChildren();
    let h = this.drawRows(sc, opts);
    if (sc.tree) h = this.drawTree(sc.tree, h);
    this.svg.setAttribute("viewBox", `0 0 ${W} ${Math.max(h, 200)}`);
  }

  // ---- seqs

  private drawRows(sc: Scene, opts: Opts): number {
    const keep = new Set<string>();
    if (!sc.rows.length) {
      this.prune(this.items, keep);
      return 0;
    }
    const roots = sc.rows.filter((r) => !r.parent);
    const lineOf = (r: Row): number => (r.parent ? roots.length + r.depth - 1 : roots.indexOf(r));
    const lines = Math.max(...sc.rows.map(lineOf)) + 1;
    const cols = Math.max(1, ...roots.map((r) => r.slots.length));
    const slotW = clamp((W - 80) / cols, 14, 64);
    const x0 = (W - cols * slotW) / 2;
    const lift = opts.lifts ? HB + 44 : 0;
    const base0 = 16 + REG + lift + HB;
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
      if (typeof v !== "number") return HB / 2;
      const span = opts.vmax - opts.vmin || 1;
      return 8 + ((v - opts.vmin) / span) * (HB - 8);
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

    // annotations
    const regionsOn = new Map<string, number>();
    for (const rg of sc.regions) {
      const r = sc.rows.find((q) => q.s === rg.s);
      if (!r) continue;
      const i = regionsOn.get(r.s) ?? 0;
      regionsOn.set(r.s, i + 1);
      const x = rowX(r);
      const y = baseOf(lineOf(r)) - HB - 12 - i * 16;
      const a = x + rg.from * slotW + 2;
      const z = Math.max(a + 4, x + rg.to * slotW - 2);
      const cls = rg.live ? "line live" : "line";
      el("path", { d: `M ${a} ${y + 6} V ${y} H ${z} V ${y + 6}`, class: cls }, this.deco);
      text(this.deco, a + 2, y - 4, `${rg.name} [${rg.from}..${rg.to})`, `lbl${rg.live ? " live" : ""}`, "start");
    }
    // held items hover over the hole they left, lifted out of the row
    const lifted = new Map<string, Pt>();
    for (const hd of sc.held) {
      const r = hd.over ? sc.rows.find((q) => q.s === hd.over?.s) : roots[0];
      const line = r ? lineOf(r) : 0;
      const cx = hd.over && r ? rowX(r) + hd.over.k * slotW + slotW / 2 : (this.lastX.get(hd.id) ?? x0 + slotW / 2);
      const b = baseOf(line) - HB - REG + 4;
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

    this.prune(this.items, keep);
    return baseOf(lines - 1) + 72;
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

  private prune<E extends Element>(m: Map<string, E>, keep: Set<string>): void {
    for (const [id, e] of m) {
      if (keep.has(id)) continue;
      e.remove();
      m.delete(id);
      this.lastX.delete(id);
      this.pos.delete(id);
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
    this.prune(this.nodes, keepN);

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
    for (const [k, p] of this.edges) {
      if (keepE.has(k)) continue;
      p.remove();
      this.edges.delete(k);
    }
    this.tween(target);
    return top + (tree.depth + 1) * ROW_H + 30;
  }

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
