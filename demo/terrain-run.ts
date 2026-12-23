import { dijkstra } from "../algos/dijkstra";
import { own } from "../src/bag";
import type { Trace, Val } from "../src/contract";
import { plainGraph, type GraphData } from "../src/graph";
import { Player } from "../src/player";
import { cellOf, cut, gridData, idOf, N, type Cuts } from "./terrain";

// beats: a unit of cost at a time. cells: a settled cell at a time. every: every step
export type Level = "beats" | "cells" | "every";
export type Waiting = { cell: number; left: number };
// null on the map, where nothing has run yet
export type View = { settled: number[]; waiting: Waiting[] } | null;

/**
 * The terrain scene's state: the ground, the finished distances, and a place in the run.
 *
 * Distances come from the plain algorithm and are redone on every change. The trace is
 * made only when something moves off the map, and dropped when the ground changes.
 */
export class TerrainRun {
  level: Level = "beats";
  dist: number[] = [];
  pos = 0; // steps run. 0 is the map
  clock = -1; // the unit of cost being worked on, -1 on the map. kept beside pos: some units have no steps
  private run: { player: Player; cuts: Cuts } | null = null;

  constructor(
    private makeTrace: (g: GraphData, from: string) => Trace,
    public cost: number[],
    public from = "0,0",
  ) {
    this.solve();
  }

  private solve(): void {
    const g = plainGraph(gridData(this.cost)) as Parameters<typeof dijkstra>[0];
    const { dist } = dijkstra(g, this.from);
    this.dist = this.cost.map((_, i) => {
      const d = dist.get(idOf(i));
      if (d === undefined) throw new Error(`terrain: ${idOf(i)} was never reached`);
      return d;
    });
    this.run = null;
    this.pos = 0;
    this.clock = -1;
  }

  /** New ground, or the same ground from another cell. Goes back to the map. */
  set(cost: number[], from = this.from): void {
    this.cost = cost;
    this.from = from;
    this.solve();
  }

  /** Paints cells with one cost. False when they already had it, and then nothing is redone. */
  paint(cells: number[], cost: number): boolean {
    const todo = cells.filter((i) => this.cost[i] !== cost);
    if (!todo.length) return false;
    const next = this.cost.slice();
    for (const i of todo) next[i] = cost;
    this.set(next);
    return true;
  }

  private traced(): { player: Player; cuts: Cuts } {
    if (!this.run) {
      const trace = this.makeTrace(gridData(this.cost), this.from);
      this.run = { player: new Player(trace), cuts: cut(trace) };
    }
    return this.run;
  }

  get player(): Player {
    return this.traced().player;
  }

  /** The last place on the level's scale. The map is place 0 on each of them. */
  get end(): number {
    if (this.level === "beats") return Math.max(...this.dist) + 1;
    return this.level === "cells" ? N * N : this.player.trace.steps.length;
  }

  get at(): number {
    if (this.level === "beats" || this.pos === 0) return this.clock + 1;
    return this.level === "cells" ? this.traced().cuts.cells.indexOf(this.pos) : this.pos;
  }

  /** Moves to a place on the level's scale, clamped to it. */
  seek(at: number): void {
    const to = Math.max(0, Math.min(Math.trunc(at), this.end));
    if (to === 0) {
      this.pos = 0;
      this.clock = -1;
    } else {
      const { beats, cells } = this.traced().cuts;
      if (this.level === "beats") {
        this.clock = to - 1;
        this.pos = beats[this.clock];
      } else {
        this.pos = this.level === "cells" ? cells[to] : to;
        this.clock = beats.findIndex((p) => p >= this.pos);
      }
    }
    if (this.run) this.run.player.seek(this.pos);
  }

  /** Changes the level and stays in place: a coarser one runs on to the end of the cell or the beat it is in. */
  setLevel(level: Level): void {
    this.level = level;
    if (this.pos === 0) return;
    const { player, cuts } = this.traced();
    if (level === "beats") this.pos = cuts.beats[this.clock];
    if (level === "cells") this.pos = cuts.cells.find((p) => p >= this.pos) ?? player.trace.steps.length;
    player.seek(this.pos);
  }

  /** The cell a "cells" place has just settled. */
  get cell(): string | null {
    return this.level === "cells" && this.pos > 0 ? this.traced().cuts.pops[this.at - 1].v : null;
  }

  /** How many cells the last cell or beat settled, and how many it reached. */
  get counts(): { settled: number; reached: number } {
    if (this.pos === 0) return { settled: 0, reached: 0 };
    const { player, cuts } = this.traced();
    const start = this.level === "cells" ? cuts.cells[this.at - 1] : this.clock > 0 ? cuts.beats[this.clock - 1] : 0;
    const out = { settled: 0, reached: 0 };
    for (const { ops } of player.trace.steps.slice(start, this.pos)) {
      for (const o of ops) {
        if (o.o === "set" && o.at.s === "settled") out.settled++;
        // the source is queued by dijkstra's own push, not by an edge
        if (o.o === "set" && o.at.s === "prev" && o.was === undefined) out.reached++;
      }
    }
    return out;
  }

  view(): View {
    if (this.pos === 0) return null;
    const { structs } = this.player.store;
    // none of them is there for the first steps
    const keyed = (name: string): Record<string, Val> => {
      const st = own(structs, name);
      return st?.shape === "keyed" ? st.vals : {};
    };
    const settled = keyed("settled");
    const pq = own(structs, "pq");
    const waiting = pq?.shape === "seq" ? pq.items.map((item): Waiting => {
      const rec = typeof item.v === "object" && item.v !== null && "$rec" in item.v ? item.v.$rec : {};
      if (typeof rec.v !== "string" || typeof rec.d !== "number") throw new Error("terrain: a queue entry is not a cell");
      return { cell: cellOf(rec.v), left: rec.d - this.clock };
    }) : [];
    // between two statements a cell can be in hand: reached and not pushed yet, or popped and not settled yet
    const queued = new Set(waiting.map((w) => w.cell));
    for (const [id, d] of Object.entries(keyed("dist"))) {
      if (typeof d === "number" && !Object.hasOwn(settled, id) && !queued.has(cellOf(id))) waiting.push({ cell: cellOf(id), left: d - this.clock });
    }
    return { settled: Object.keys(settled).map(cellOf), waiting };
  }
}
