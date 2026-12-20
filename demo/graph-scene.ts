import { own } from "../src/bag";
import type { Loc, Snapshot, SpanInst, Step, StructId, Val } from "../src/contract";

/**
 * Pure graph view-model builder. Projects a `graph` structure together with
 * scene-supplied {@link Lens} overlays (`dist`, `prev`, `settled`) into
 * drawable vertices and edges. The algorithm itself never knows how the scene
 * labels or colors these maps.
 */

// which structures the view reads, by name. size: the record field that sets a queue bar's height.
// label: the edge field written beside an edge, "w" if absent
export type Lens = { graph: StructId; dist?: StructId; prev?: StructId; settled?: StructId; size?: string; label?: string };
// frontier: has a distance, not settled yet
export type VState = "unseen" | "frontier" | "settled";
export type Vertex = {
  id: string;
  x: number;
  y: number;
  dist: string; // "" while there is none; the renderer draws ∞
  state: VState;
  read: boolean;
  written: boolean;
  tags: { name: string; live: boolean }[];
};
export type GEdge = { id: string; from: string; to: string; label: string; directed: boolean; tree: boolean; read: boolean };
export type GraphView = { s: StructId; vertices: Vertex[]; edges: GEdge[] };

const scalar = (v: Val | undefined): string => (typeof v === "number" || typeof v === "string" ? String(v) : "");

/**
 * Builds a {@link GraphView} from a snapshot, open frames (`live`, outermost first),
 * the current step, and the scene's {@link Lens}. Returns `null` if `lens.graph` is absent.
 */
export function graphView(snap: Snapshot, live: SpanInst[], step: Step | null, lens: Lens): GraphView | null {
  const st = own(snap, lens.graph);
  if (st?.shape !== "graph") return null;
  // a lens structure not made yet reads as empty
  const keyed = (s?: StructId): Record<string, Val> => {
    const k = s ? own(snap, s) : undefined;
    return k?.shape === "keyed" ? k.vals : {};
  };
  const dist = keyed(lens.dist);
  const prev = keyed(lens.prev);
  const settled = keyed(lens.settled);

  // a read or a write of dist[v], prev[v] or settled[v] is a read or a write of v; an edge is touched by its own id
  const about = new Set([lens.graph, lens.dist, lens.prev, lens.settled]);
  const touched = (locs: Loc[]): Set<string> =>
    new Set(locs.filter((l) => about.has(l.s) && l.k !== undefined).map((l) => String(l.k)));
  const reads = touched(step?.reads ?? []);
  const writes = touched(step?.writes ?? []);

  // roles on a vertex. one per name, the deepest frame's wins
  const tags = new Map<string, { id: string; live: boolean }>();
  live.forEach((sp, i) => {
    const an = snap[`anno:${sp.id}`];
    if (an?.shape !== "vars") return;
    for (const [name, v] of Object.entries(an.vals)) {
      if (typeof v !== "object" || v === null || !("$ref" in v)) continue;
      if (v.$ref.s === lens.graph && v.$ref.k !== undefined) tags.set(name, { id: String(v.$ref.k), live: i === live.length - 1 });
    }
  });

  const ids = Object.keys(st.verts);
  const vertices: Vertex[] = ids.map((id, i) => {
    const f = st.verts[id];
    const turn = (2 * Math.PI * i) / ids.length;
    return {
      id,
      x: typeof f.x === "number" ? f.x : Math.cos(turn),
      y: typeof f.y === "number" ? f.y : Math.sin(turn),
      dist: scalar(own(dist, id)),
      state: Object.hasOwn(settled, id) ? "settled" : Object.hasOwn(dist, id) ? "frontier" : "unseen",
      read: reads.has(id),
      written: writes.has(id),
      tags: [...tags].filter(([, t]) => t.id === id).map(([name, t]) => ({ name, live: t.live })),
    };
  });
  const label = lens.label ?? "w";
  const edges: GEdge[] = Object.entries(st.edges).map(([id, e]) => ({
    id,
    from: e.from,
    to: e.to,
    label: scalar(own(e.f, label)),
    directed: !!st.directed,
    tree: own(prev, e.to) === e.from || (!st.directed && own(prev, e.from) === e.to),
    read: reads.has(id),
  }));
  return { s: lens.graph, vertices, edges };
}
