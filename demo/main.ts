import { builds } from "virtual:builds";
import type { Trace } from "../src/contract";
import { Player } from "../src/player";
import { Session } from "../src/runtime";
import { drawnNames, notedMarks, segments, type Mark } from "./annotated";
import type { Lens } from "./graph-scene";
import { TEACHING } from "./graphs";
import { fromSearch, MAX_KEYS, parseValues, toSearch, type Input, type Kind, type Run } from "./link";
import { bookkeeping, caption, codeMarks, nextStop, prevStop, scene, sizeOf, stops } from "./scene";
import { Stage } from "./stage";

/**
 * Demo page entry point. Coordinates algorithm selection, session/trace
 * lifecycle, playback controls, keyboard shortcuts, and rendering of the
 * {@link Stage}, highlighted source panel, caption, and call stack.
 */

// lens: how the scene reads a graph and the structures beside it. bar: the tallest bar, if not 140
type Algo = { file: string; kind: Kind; lens?: Lens; bar?: number };
const ALGOS: Record<string, Algo> = {
  quicksort: { file: "quicksort", kind: "seq" },
  insertion: { file: "insertion", kind: "seq" },
  mergesort: { file: "mergesort", kind: "seq" },
  avl: { file: "avl", kind: "tree" },
  dijkstra: { file: "dijkstra", kind: "graph", lens: { graph: "g", dist: "dist", prev: "prev", settled: "settled", size: "d" }, bar: 72 },
};

const $ = <T extends HTMLElement>(id: string): T => {
  const e = document.getElementById(id);
  if (!e) throw new Error(`demo: no #${id} in the page`);
  return e as T;
};

const ui = {
  algo: $<HTMLSelectElement>("algo"),
  seqControls: $("seq-controls"),
  treeControls: $("tree-controls"),
  values: $<HTMLInputElement>("values"),
  shuffle: $<HTMLButtonElement>("shuffle"),
  random: $<HTMLButtonElement>("random"),
  run: $<HTMLButtonElement>("run"),
  key: $<HTMLInputElement>("key"),
  insert: $<HTMLButtonElement>("insert"),
  insertRandom: $<HTMLButtonElement>("insert-random"),
  clear: $<HTMLButtonElement>("clear"),
  graphControls: $("graph-controls"),
  source: $<HTMLSelectElement>("source"),
  runGraph: $<HTMLButtonElement>("run-graph"),
  status: $("status"),
  svg: document.getElementById("stage") as unknown as SVGSVGElement,
  fname: $("fname"),
  plain: { box: $("code"), gutter: $("gutter"), src: $("src") },
  noted: { box: $("noted-code"), gutter: $("noted-gutter"), src: $("noted-src") },
  captionText: $("caption-text"),
  captionResult: $("caption-result"),
  stack: $("stack"),
  first: $<HTMLButtonElement>("first"),
  back: $<HTMLButtonElement>("back"),
  play: $<HTMLButtonElement>("play"),
  step: $<HTMLButtonElement>("step"),
  last: $<HTMLButtonElement>("last"),
  scrub: $<HTMLInputElement>("scrub"),
  counter: $("counter"),
  speed: $<HTMLInputElement>("speed"),
  gChanges: $<HTMLButtonElement>("g-changes"),
  gEvery: $<HTMLButtonElement>("g-every"),
  link: $<HTMLButtonElement>("link"),
};

const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
const stage = new Stage(ui.svg);

const state = {
  algo: "quicksort",
  session: null as Session | null,
  tree: null as object | null, // the avl session's Tree
  input: { kind: "seq", values: [] } as Input, // what the run on the stage was given, not what the fields say now
  trace: null as Trace | null,
  player: null as Player | null,
  stops: [0],
  every: false,
  timer: 0,
  playing: false,
  vmin: 0,
  vmax: 1,
  lifts: false,
  slices: false,
  booted: false,
};

// ---- status

function say(msg: string): void {
  ui.status.textContent = msg;
  ui.status.classList.remove("error");
}

function fail(err: unknown): void {
  console.error("demo:", err);
  ui.status.textContent = `error — ${err instanceof Error ? err.message : String(err)}`;
  ui.status.classList.add("error");
  pause();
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

// ---- sessions and traces

function buildOf(algo: string): (typeof builds)[string] {
  const b = builds[ALGOS[algo].file];
  if (!b) throw new Error(`no build for ${algo}; is algos/${ALGOS[algo].file}.ts there?`);
  return b;
}

// a trace with no steps: lets the page draw a session before any action has run
function blank(session: Session): Trace {
  const b = session.build;
  return {
    v: 1,
    algo: { id: b.name, sourceHash: b.sourceHash },
    action: { name: "", args: [] },
    seed: 0,
    source: { files: [{ name: b.name, text: b.display }], ranges: b.ranges, spans: b.spans },
    init: session.tracer.store.snapshot(),
    steps: [],
    spans: [],
  };
}

/** Computes bar-height bounds `[vmin, vmax]` across initial items and items inserted during the trace. */
function valueBounds(trace: Trace, sizeField?: string): { vmin: number; vmax: number } {
  const numOf = (v: Parameters<typeof sizeOf>[0]): number[] => {
    const n = sizeOf(v, sizeField);
    return n === null ? [] : [n];
  };
  const nums = [
    ...Object.values(trace.init).flatMap((st) => (st.shape === "seq" ? st.items.flatMap((i) => numOf(i.v)) : [])),
    ...trace.steps.flatMap((s) => s.ops.flatMap((o) => (o.o === "ins" ? numOf(o.item.v) : []))),
  ];
  return { vmin: Math.min(0, ...nums), vmax: Math.max(1, ...nums) };
}

/** Loads a trace into a new {@link Player}, computes stop points and bar scale bounds, and renders step `at`. */
function load(trace: Trace, input: Input, at = 0): void {
  state.input = input;
  state.trace = trace;
  state.player = new Player(trace);
  state.stops = stops(trace, state.every);
  const skip = bookkeeping(trace);
  state.lifts = trace.steps.some((s) => s.ops.some((o) => o.o === "move" && skip.has(o.to.s)));
  state.slices = trace.steps.some((s) => s.ops.some((o) => o.o === "new" && o.from !== undefined));
  const bounds = valueBounds(trace, ALGOS[state.algo].lens?.size);
  state.vmin = bounds.vmin;
  state.vmax = bounds.vmax;
  ui.scrub.max = String(trace.steps.length);
  state.player.seek(at);
  render();
  // the address names the run on the stage, without a step. a plain visit keeps its plain address
  if (state.booted) address(toSearch(currentRun(0)));
}

function currentRun(step: number): Run {
  return { algo: state.algo, input: state.input, step, every: state.every };
}

// replaced, not pushed: back leaves the page
function address(search: string | null): void {
  history.replaceState(null, "", `${location.pathname}${search ?? ""}`);
}

async function copyLink(): Promise<void> {
  pause();
  const search = toSearch(currentRun(state.player?.pos ?? 0));
  if (search === null) throw new Error(`a link takes at most ${MAX_KEYS} keys`);
  address(search);
  try {
    await navigator.clipboard.writeText(location.href);
    say("link copied: this run, at this step");
  } catch (err) {
    console.error("demo: clipboard refused", err);
    say("couldn't reach the clipboard. the link is in the address bar");
  }
}

function runSort(play: boolean, at = 0): void {
  pause();
  const values = parseValues(ui.values.value);
  const { build, run } = buildOf(state.algo);
  const action = build.actions[0];
  const session = new Session(build, run);
  state.session = session;
  stage.reset();
  const trace = session.run(action, [session.seq("a", values)]);
  load(trace, { kind: "seq", values }, at);
  say(`${action}(${values.join(", ")}): ${trace.steps.length} steps`);
  if (play) start();
}

function newTree(): void {
  pause();
  const { build, run } = buildOf("avl");
  const session = new Session(build, run);
  state.session = session;
  state.tree = session.create("Tree");
  stage.reset();
  load(blank(session), { kind: "tree", keys: [] });
  say("empty tree. insert a key");
}

const treeKeys = (): number[] => (state.input.kind === "tree" ? state.input.keys : []);

function insertKey(k: number, play = true, at = 0): void {
  if (!Number.isFinite(k)) throw new Error("enter a number to insert");
  const { session, tree, player } = state;
  if (!session || !tree) throw new Error("no tree session");
  pause();
  // the session is already past this trace; the stage catches up before the next one
  if (player && player.pos < player.trace.steps.length) {
    player.seek(player.trace.steps.length);
    render();
  }
  const keys = treeKeys();
  const dup = keys.includes(k);
  const trace = session.run("insert", [tree, k]);
  load(trace, { kind: "tree", keys: [...keys, k] }, at);
  say(`insert(${k}): ${trace.steps.length} steps${dup ? ` · ${k} is already in the tree, nothing changes` : ""}`);
  if (play) start();
}

// a fresh session per run: the structures the code makes are named after its locals, and a second run would make dist#2
function runGraph(play: boolean, at = 0): void {
  pause();
  const { build, run } = buildOf(state.algo);
  const session = new Session(build, run);
  state.session = session;
  stage.reset();
  const source = ui.source.value;
  const trace = session.run("dijkstra", [session.graph("g", TEACHING), source]);
  load(trace, { kind: "graph", from: source }, at);
  say(`dijkstra from ${source}: ${trace.steps.length} steps`);
  if (play) start();
}

function show(algo: string): Kind {
  if (!ALGOS[algo]) throw new Error(`unknown algorithm ${algo}`);
  state.algo = algo;
  const kind = ALGOS[algo].kind;
  ui.seqControls.hidden = kind !== "seq";
  ui.treeControls.hidden = kind !== "tree";
  ui.graphControls.hidden = kind !== "graph";
  return kind;
}

function pick(algo: string): void {
  const kind = show(algo);
  if (kind === "tree") newTree();
  else if (kind === "graph") runGraph(false);
  else runSort(false);
}

/** Runs a link's input again and stops, paused, at its step. */
function open({ algo, input, step, every }: Run): void {
  ui.algo.value = algo;
  show(algo);
  setEvery(every);
  if (input.kind === "seq") {
    ui.values.value = input.values.join(", ");
    runSort(false, step);
  } else if (input.kind === "graph") {
    ui.source.value = input.from;
    runGraph(false, step);
  } else {
    newTree();
    input.keys.forEach((k, i) => insertKey(k, false, i === input.keys.length - 1 ? step : 0));
  }
}

// ---- playback

function interval(): number {
  return 1000 / Number(ui.speed.value || 4);
}

function syncDur(): void {
  const d = reduced.matches ? 0 : Math.round(Math.min(420, interval() * 0.85));
  stage.dur = d;
  document.documentElement.style.setProperty("--dur", `${d}ms`);
}

function seek(pos: number): void {
  const p = state.player;
  if (!p) return;
  p.seek(pos);
  render();
}

function forward(): boolean {
  const p = state.player;
  if (!p || p.pos >= p.trace.steps.length) return false;
  seek(nextStop(state.stops, p.pos));
  return true;
}

function backward(): void {
  const p = state.player;
  if (p) seek(prevStop(state.stops, p.pos));
}

function start(): void {
  const p = state.player;
  if (!p || !p.trace.steps.length) return;
  if (p.pos >= p.trace.steps.length) seek(0);
  state.playing = true;
  ui.play.textContent = "pause";
  const tick = guard((): void => {
    if (!state.playing) return;
    if (!forward() || (state.player && state.player.pos >= state.player.trace.steps.length)) {
      pause();
      return;
    }
    state.timer = window.setTimeout(tick, interval());
  });
  window.clearTimeout(state.timer);
  state.timer = window.setTimeout(tick, interval());
}

function pause(): void {
  state.playing = false;
  window.clearTimeout(state.timer);
  ui.play.textContent = "play";
}

function setEvery(every: boolean): void {
  state.every = every;
  ui.gEvery.setAttribute("aria-pressed", String(every));
  ui.gChanges.setAttribute("aria-pressed", String(!every));
  if (state.trace) state.stops = stops(state.trace, every);
  render();
}

// ---- render

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

type Pane = { box: HTMLElement; gutter: HTMLElement; src: HTMLElement };
const painted = new WeakMap<Pane, string>();

/** Renders a code pane with `marks` as classed spans, and scrolls the current lines into view. */
function paintCode(pane: Pane, text: string, marks: Mark[]): void {
  const key = JSON.stringify([text, marks]);
  if (key === painted.get(pane)) return;
  painted.set(pane, key);
  pane.src.innerHTML = segments(text, marks)
    .map((s) => (s.cls ? `<span class="${s.cls}">${esc(s.text)}</span>` : esc(s.text)))
    .join("");
  const lines = text.split("\n").length;
  if (pane.gutter.dataset.lines !== String(lines)) {
    pane.gutter.dataset.lines = String(lines);
    pane.gutter.textContent = Array.from({ length: lines }, (_, i) => i + 1).join("\n");
  }
  const hits = pane.src.querySelectorAll<HTMLElement>(".cur, .fired");
  if (!hits.length) return;
  const { box } = pane;
  const last = hits[hits.length - 1];
  const top = hits[0].offsetTop;
  const bottom = last.offsetTop + last.offsetHeight;
  if (top < box.scrollTop + 16) box.scrollTop = Math.max(0, top - 40);
  else if (bottom > box.scrollTop + box.clientHeight - 16) box.scrollTop = bottom - box.clientHeight + 40;
}

function renderStack(frames: ReturnType<typeof scene>["stack"]): void {
  ui.stack.replaceChildren();
  for (const f of [...frames].reverse()) {
    const li = document.createElement("li");
    li.className = f.current ? "current" : "";
    const name = document.createElement("div");
    name.className = "fname";
    name.textContent = `${f.name}  ·  ${f.frame}`;
    const dl = document.createElement("dl");
    for (const l of f.locals) {
      const dt = document.createElement("dt");
      dt.textContent = l.name;
      const dd = document.createElement("dd");
      dd.textContent = l.held ? `${l.text}  (held)` : l.text;
      if (l.held) dd.className = "held";
      dl.append(dt, dd);
    }
    li.append(name, dl);
    ui.stack.append(li);
  }
  if (!frames.length) {
    const li = document.createElement("li");
    li.textContent = "no live frames";
    li.className = "dim";
    ui.stack.append(li);
  }
}

function render(): void {
  const { player, trace } = state;
  if (!player || !trace) return;
  syncDur();
  const step = player.pos > 0 ? trace.steps[player.pos - 1] : null;
  const algo = ALGOS[state.algo];
  const sc = scene(player.store.structs, trace, step, algo.lens);
  stage.draw(sc, { vmin: state.vmin, vmax: state.vmax, lifts: state.lifts, slices: state.slices, bar: algo.bar, size: algo.lens?.size });

  const text = trace.source.files[0]?.text ?? "";
  ui.fname.textContent = `${trace.source.files[0]?.name ?? ""}.ts`;
  const { fn, cur } = codeMarks(trace, step);
  paintCode(ui.plain, text, [...(fn ? [{ at: fn, cls: "fn" }] : []), ...(cur ? [{ at: cur, cls: "cur" }] : [])]);
  const { build } = buildOf(state.algo);
  paintCode(ui.noted, build.source, notedMarks(build, step, { fn, cur }, drawnNames(sc)));
  const cap = caption(trace, step);
  ui.captionText.textContent = cap.text || (step ? "" : player.trace.steps.length ? "ready" : "");
  ui.captionResult.textContent = cap.result === null ? "" : String(cap.result);
  ui.captionResult.className = `result${cap.result === null ? "" : ` ${cap.result}`}`;
  renderStack(sc.stack);

  const n = trace.steps.length;
  ui.scrub.value = String(player.pos);
  const where = state.every ? "" : `  ·  stop ${state.stops.filter((s) => s <= player.pos).length - 1}/${state.stops.length - 1}`;
  ui.counter.textContent = `step ${player.pos} / ${n}${where}`;
}

// ---- wiring

function shuffle(values: number[]): number[] {
  const a = values.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

ui.algo.addEventListener("change", guard(() => pick(ui.algo.value)));
ui.run.addEventListener("click", guard(() => runSort(true)));
ui.values.addEventListener("keydown", guard((e: KeyboardEvent) => {
  if (e.key === "Enter") runSort(true);
}));
ui.shuffle.addEventListener("click", guard(() => {
  ui.values.value = shuffle(parseValues(ui.values.value)).join(", ");
  runSort(true);
}));
ui.random.addEventListener("click", guard(() => {
  const n = 6 + Math.floor(Math.random() * 7);
  ui.values.value = Array.from({ length: n }, () => 1 + Math.floor(Math.random() * 20)).join(", ");
  runSort(true);
}));
ui.insert.addEventListener("click", guard(() => {
  if (ui.key.value.trim() === "") throw new Error("enter a number to insert");
  insertKey(Number(ui.key.value));
}));
ui.key.addEventListener("keydown", guard((e: KeyboardEvent) => {
  if (e.key === "Enter") ui.insert.click();
}));
ui.insertRandom.addEventListener("click", guard(() => {
  const free = Array.from({ length: 99 }, (_, i) => i + 1).filter((k) => !treeKeys().includes(k));
  if (!free.length) throw new Error("every key from 1 to 99 is already in the tree");
  const k = free[Math.floor(Math.random() * free.length)];
  ui.key.value = String(k);
  insertKey(k);
}));
ui.clear.addEventListener("click", guard(newTree));
for (const id of Object.keys(TEACHING.vertices)) ui.source.add(new Option(id, id));
ui.runGraph.addEventListener("click", guard(() => runGraph(true)));
ui.source.addEventListener("change", guard(() => runGraph(false)));

ui.first.addEventListener("click", guard(() => (pause(), seek(0))));
ui.back.addEventListener("click", guard(() => (pause(), backward())));
ui.step.addEventListener("click", guard(() => (pause(), forward())));
ui.last.addEventListener("click", guard(() => (pause(), seek(state.player?.trace.steps.length ?? 0))));
ui.play.addEventListener("click", guard(() => (state.playing ? pause() : start())));
ui.scrub.addEventListener("input", guard(() => (pause(), seek(Number(ui.scrub.value)))));
ui.speed.addEventListener("input", guard(syncDur));
ui.gChanges.addEventListener("click", guard(() => setEvery(false)));
ui.gEvery.addEventListener("click", guard(() => setEvery(true)));
ui.link.addEventListener("click", () => void copyLink().catch(fail));
reduced.addEventListener("change", guard(syncDur));

document.addEventListener("keydown", guard((e: KeyboardEvent) => {
  const t = e.target as HTMLElement | null;
  const typing = t instanceof HTMLInputElement ? t.type === "text" || t.type === "number" : t instanceof HTMLSelectElement;
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === "ArrowRight") {
    e.preventDefault();
    pause();
    forward();
  } else if (e.key === "ArrowLeft") {
    e.preventDefault();
    pause();
    backward();
  } else if (e.key === " ") {
    e.preventDefault();
    if (state.playing) pause();
    else start();
  }
}));

window.addEventListener("error", (e) => fail(e.error ?? e.message));
window.addEventListener("unhandledrejection", (e) => fail(e.reason));

guard(() => {
  syncDur();
  try {
    const kinds = new Map(Object.entries(ALGOS).map(([id, a]) => [id, a.kind]));
    const run = fromSearch(location.search, kinds, Object.keys(TEACHING.vertices));
    if (run) open(run);
    else pick(ui.algo.value);
  } catch (err) {
    // a bad link still gets a working page, with the reason in the status line
    pick(ui.algo.value);
    fail(err);
  }
  state.booted = true;
})();
