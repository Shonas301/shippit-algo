import { builds } from "virtual:builds";
import quicksortSource from "../algos/quicksort.ts?raw";
import type { Trace } from "../src/contract";
import { Player } from "../src/player";
import { Session } from "../src/runtime";
import { captions, frameNames, instrumentedLine, lineAt, seqView, sourcePair } from "./how-facts";
import { bookkeeping, caption, codeMarks, isChange, nextStop, prevStop, stops } from "./scene";

// the how-it-works page. every trace it shows is run here, from the same builds the visualizer uses

const NS = "http://www.w3.org/2000/svg";
const INPUT = [3, 1, 2];

const el = <T extends Element = HTMLElement>(id: string): T => {
  const e = document.getElementById(id);
  if (!e) throw new Error(`how: no #${id} in the page`);
  return e as unknown as T;
};

const esc = (s: unknown): string =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

function fail(err: unknown): void {
  console.error("how:", err);
  const s = el("status");
  s.hidden = false;
  s.textContent = `error — ${err instanceof Error ? err.message : String(err)}`;
}

function buildOf(name: string): (typeof builds)[string] {
  const b = builds[name];
  if (!b) throw new Error(`how: no build for ${name}; is algos/${name}.ts there?`);
  return b;
}

// ---- the player

function player(trace: Trace): void {
  const names = frameNames(trace);
  const text = trace.source.files[0].text;
  const N = trace.steps.length;
  const skip = bookkeeping(trace);
  const changes = trace.steps.filter((s) => isChange(s, skip)).length;
  for (const id of ["n-steps", "n-steps2"]) el(id).textContent = String(N);
  el("n-changes").textContent = String(changes);

  const svg = el<SVGSVGElement>("stage");
  const SW = 110, X0 = 45, BASE = 200, UNIT = 52;
  svg.innerHTML =
    `<line x1="30" y1="${BASE}" x2="390" y2="${BASE}" stroke="#8f7524"/>` +
    INPUT.map((_, k) => `<text x="${X0 + k * SW + 45}" y="${BASE + 20}" text-anchor="middle" fill="#6d6750" font-size="12" font-family="JetBrains Mono">[${k}]</text>`).join("") +
    `<g id="regs"></g><g id="items"></g><g id="roles"></g>`;
  const init = trace.init.a;
  if (!init || init.shape !== "seq") throw new Error("how: the quicksort trace has no seq a");
  const items: Record<string, SVGGElement> = {};
  for (const it of init.items) {
    const v = Number(it.v);
    const g = document.createElementNS(NS, "g");
    g.setAttribute("class", "item");
    g.style.transition = "transform .45s cubic-bezier(.4,.1,.2,1)";
    const h = v * UNIT;
    g.innerHTML =
      `<rect x="0" y="${BASE - h}" width="90" height="${h}" fill="#162038" stroke="#d4af37" stroke-width="1.5"/>` +
      `<rect x="6" y="${BASE - h + 6}" width="78" height="${h - 12}" fill="none" stroke="#8f7524"/>` +
      `<text x="45" y="${BASE - h + 34}" text-anchor="middle" fill="#ece4cf" font-size="24" font-family="Josefin Sans">${esc(v)}</text>` +
      `<text x="45" y="${BASE - h - 8}" text-anchor="middle" fill="#9c937c" font-size="11" font-family="JetBrains Mono">${esc(it.id)}</text>`;
    el("items").appendChild(g);
    items[it.id] = g;
  }

  const bracket = (from: number, to: number, y: number, label: string, color: string): string => {
    if (to <= from) return `<text x="${X0 + from * SW}" y="${y + 4}" fill="${color}" font-size="12" font-family="Jost">${label} (empty)</text>`;
    const x1 = X0 + from * SW, x2 = X0 + to * SW - 20;
    return `<path d="M${x1} ${y - 6}V${y}H${x2}V${y - 6}" fill="none" stroke="${color}" stroke-width="1.5"/><text x="${x1}" y="${y + 16}" fill="${color}" font-size="12" font-family="Jost">${label}</text>`;
  };

  const src = el("src");
  src.innerHTML = text.split("\n").map((l, i) => `<span class="ln"><i>${i + 1}</i>${esc(l) || " "}</span>`).join("");
  const lines = [...src.querySelectorAll<HTMLElement>(".ln")];
  const scrub = el<HTMLInputElement>("scrub");
  scrub.max = String(N);

  const p = new Player(trace);
  let at = stops(trace, true);
  let timer = 0;

  function render(): void {
    const step = p.pos > 0 ? trace.steps[p.pos - 1] : null;
    const v = seqView(p.store.snapshot(), "a", names);
    v.items.forEach((it, k) => (items[it.id].style.transform = `translate(${X0 + k * SW}px,0)`));
    el("regs").innerHTML =
      (v.active ? bracket(v.active.from, v.active.to, BASE + 44, "active", "#8f7524") : "") +
      (v.smaller ? bracket(v.smaller.from, v.smaller.to, BASE + 72, "smaller", "#4fb39a") : "");
    const k = v.pivot ? v.items.findIndex((x) => x.id === v.pivot) : -1;
    el("roles").innerHTML = k >= 0 ? `<text x="${X0 + k * SW + 45}" y="34" text-anchor="middle" fill="#d4af37" font-size="14" font-family="Josefin Sans">pivot ▾</text>` : "";

    const m = codeMarks(trace, step);
    const span = (r: [number, number] | null): [number, number] | null => (r ? [lineAt(text, r[0]), lineAt(text, r[1])] : null);
    const fn = span(m.fn), cur = span(m.cur);
    lines.forEach((e, i) => {
      e.classList.toggle("fn", !!fn && i >= fn[0] && i <= fn[1]);
      e.classList.toggle("cur", !!cur && i >= cur[0] && i <= cur[1]);
    });

    const c = caption(trace, step);
    const res = c.result === null ? "" : `<span class="res ${c.result ? "t" : "f"}">${c.result}</span>`;
    el("cap").innerHTML = !step
      ? `<span style="color:#9c937c">ready · ${N} steps recorded</span>`
      : (c.text ? esc(c.text) : `<span style="color:#9c937c">${step.kind} · line ${(cur?.[0] ?? 0) + 1}</span>`) + res;
    el("stack").innerHTML = v.frames.length
      ? v.frames.map((f, i) => `<li class="${i === v.frames.length - 1 ? "cur" : ""}"><b>${esc(f.name)}</b> ${esc(f.locals)}</li>`).reverse().join("")
      : "<li>empty</li>";
    scrub.value = String(p.pos);
    el("count").textContent = `${p.pos} / ${N}`;
  }

  const go = (n: number): void => {
    p.seek(n);
    render();
  };
  const play = el("pl");
  const stop = (): void => {
    clearInterval(timer);
    timer = 0;
    play.textContent = "play";
  };
  const start = (): void => {
    if (timer) return stop();
    if (p.pos >= N) go(0);
    play.textContent = "pause";
    timer = window.setInterval(guard(() => {
      go(nextStop(at, p.pos));
      if (p.pos >= N) stop();
    }), at.length > N ? 450 : 1100);
  };
  const on = (id: string, fn: () => void): void => el(id).addEventListener("click", guard(fn));
  on("b0", () => {
    stop();
    go(0);
  });
  on("be", () => {
    stop();
    go(N);
  });
  on("bn", () => {
    stop();
    go(nextStop(at, p.pos));
  });
  on("bp", () => {
    stop();
    go(prevStop(at, p.pos));
  });
  on("pl", start);
  scrub.addEventListener("input", guard(() => {
    stop();
    go(Number(scrub.value));
  }));
  const setEvery = (every: boolean): void => {
    at = stops(trace, every);
    el("gc").setAttribute("aria-pressed", String(!every));
    el("ge").setAttribute("aria-pressed", String(every));
    if (timer) {
      stop();
      start();
    }
  };
  on("gc", () => setEvery(false));
  on("ge", () => setEvery(true));
  document.addEventListener("keydown", guard((e: KeyboardEvent) => {
    if ((e.target as Element).closest?.("input,textarea,select")) return;
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    stop();
    go(e.key === "ArrowRight" ? nextStop(at, p.pos) : prevStop(at, p.pos));
  }));
  // open mid-run, on the first swap
  go(trace.steps.findIndex((s) => s.note?.startsWith("swap")) + 1);
}

// every handler goes through here, so nothing fails quietly
function guard<A extends unknown[]>(fn: (...a: A) => void): (...a: A) => void {
  return (...a) => {
    try {
      fn(...a);
    } catch (err) {
      fail(err);
    }
  };
}

// ---- the static sections, filled from the same runs

function sections(trace: Trace, code: string): void {
  el("srcfull").innerHTML = esc(quicksortSource.trim()).replace(
    /(\/\/ @\w+[^\n]*|\/\*\* @action \*\/)/g,
    '<span style="color:#d4af37">$1</span>',
  );
  el("before").textContent = sourcePair(quicksortSource, "swap");
  el("after").textContent = instrumentedLine(code, "swap").replace(/; (?=\[)/, ";\n");
  const swap = trace.steps.find((s) => s.note?.startsWith("swap"));
  if (!swap) throw new Error("how: the quicksort trace has no swap step");
  el("step12").textContent =
    `{ kind: "${swap.kind}", note: "${swap.note}",\n  ops: [\n` + swap.ops.map((o) => "    " + JSON.stringify(o)).join(",\n") + "\n  ] }";
}

function avl(): void {
  const b = buildOf("avl");
  const s = new Session(b.build, b.run);
  const tree = s.create("Tree");
  s.run("insert", [tree, 30]);
  s.run("insert", [tree, 10]);
  const t = s.run("insert", [tree, 20]);
  for (const id of ["avl-n", "avl-n2"]) el(id).textContent = String(t.steps.length);
  el("avl-caps").innerHTML = captions(t)
    .filter((c) => c.text !== "insert 20")
    .map((c) => `<li><em>${esc(c.text)}</em>${c.result === null ? "" : c.result ? ' <span class="ok">✓</span>' : ' <span class="no">✗</span>'}</li>`)
    .join("");
}

// ---- the drawn figures

function figures(): void {
  const cell = (x: number, y: number, v: number, id: string, echo = false): string =>
    `<rect x="${x}" y="${y}" width="44" height="44" fill="${echo ? "none" : "#162038"}" stroke="${echo ? "#6d6750" : "#d4af37"}" stroke-dasharray="${echo ? "4 3" : "0"}" stroke-width="1.5"/>` +
    `<text x="${x + 22}" y="${y + 28}" text-anchor="middle" font-size="18" style="fill:${echo ? "#6d6750" : "#ece4cf"}">${v}</text>` +
    `<text x="${x + 22}" y="${y + 60}" text-anchor="middle" class="t2" font-size="11">${id}</text>`;
  type Cell = [number, string, boolean?];
  const col = (cx: number, title: string, row: Cell[], held?: [number, string, number]): string =>
    `<text x="${cx}" y="22" class="gl" font-size="13">${title}</text>` +
    row.map((c, k) => cell(cx + k * 50, 150, c[0], c[1], c[2])).join("") +
    (held ? `<text x="${cx}" y="62" class="t2">key holds</text>` + cell(cx + held[2] * 50, 70, held[0], held[1]) : "");
  el("idfig").innerHTML =
    col(10, "before", [[3, "a:0"], [1, "a:1"], [2, "a:2"]]) +
    col(185, "shift 3 right", [[3, "a~2", true], [3, "a:0"], [2, "a:2"]], [1, "a:1", 1]) +
    col(360, "a[j+1] = key", [[1, "a:1"], [3, "a:0"], [2, "a:2"]]) +
    `<defs><marker id="ar2" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L10 5L0 10z" fill="#d4af37"/></marker></defs>` +
    `<g stroke="#d4af37" stroke-width="1.5" fill="none"><path d="M257 148V120" marker-end="url(#ar2)"/><path d="M212 196Q234 225 256 196" marker-end="url(#ar2)"/></g>` +
    `<text x="185" y="250" class="t2">dashed: an echo, the value a moved item left behind</text>` +
    `<text x="185" y="268" class="t2">final ids a:1 a:0 a:2 match a boxed run of the same code</text>`;

  const node = (x: number, y: number, k: number, hot = false): string =>
    `<circle cx="${x}" cy="${y}" r="19" fill="#162038" stroke="${hot ? "#4fb39a" : "#d4af37"}" stroke-width="${hot ? 2.5 : 1.5}"/><text x="${x}" y="${y + 6}" text-anchor="middle" font-size="16">${k}</text>`;
  const edge = (x1: number, y1: number, x2: number, y2: number): string =>
    `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#8f7524" stroke-width="1.5"/>`;
  el("avlfig").innerHTML =
    `<text x="20" y="22" class="gl" font-size="13">placed: balance 2 at 30</text>` +
    edge(100, 60, 60, 115) + edge(60, 115, 100, 170) + node(100, 60, 30, true) + node(60, 115, 10) + node(100, 170, 20) +
    `<text x="200" y="22" class="gl" font-size="13">rotate left at 10</text>` +
    edge(280, 60, 240, 115) + edge(240, 115, 200, 170) + node(280, 60, 30) + node(240, 115, 20, true) + node(200, 170, 10) +
    `<text x="380" y="22" class="gl" font-size="13">rotate right at 30</text>` +
    edge(450, 90, 405, 150) + edge(450, 90, 495, 150) + node(450, 90, 20, true) + node(405, 150, 10) + node(495, 150, 30) +
    `<text x="20" y="215" class="t2">green ring: the node the step's caption is about</text>`;
}

// each part on its own, so one failing leaves the rest of the page up
guard(figures)();
guard(() => {
  const b = buildOf("quicksort");
  const s = new Session(b.build, b.run);
  const trace = s.run("quicksort", [s.seq("a", INPUT)]);
  sections(trace, b.build.code);
  player(trace);
})();
guard(avl)();
