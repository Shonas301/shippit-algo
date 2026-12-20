import { setOwn } from "./bag";
import type { Fields, GraphEdge, Scalar, Struct } from "./contract";

// a graph as data: what a scene hands the session, and what a plain run walks. browser-safe

export type EdgeData = { id?: string; from: string; to: string; [field: string]: Scalar | undefined };
export type GraphData = { directed?: boolean; vertices: Record<string, Record<string, Scalar>>; edges: EdgeData[] };
// one end's view of an edge: its id, the far vertex, the edge's own fields
export type Arc = { id: string; to: string; [field: string]: Scalar };
export type GraphStruct = Extract<Struct, { shape: "graph" }>;

/** Builds a `graph` store struct from raw {@link GraphData}, validating vertex endpoints and id uniqueness. */
export function graphStruct(data: GraphData): GraphStruct {
  const verts: Record<string, Fields> = {};
  for (const [id, f] of Object.entries(data.vertices)) setOwn(verts, id, { ...f });
  const edges: Record<string, GraphEdge> = {};
  for (const { id: given, from, to, ...rest } of data.edges) {
    const id = given ?? `${from}${data.directed ? ">" : "-"}${to}`;
    for (const end of [from, to]) {
      if (!Object.hasOwn(verts, end)) throw new Error(`graph: edge ${id} names vertex ${end}, which is not there`);
    }
    if (Object.hasOwn(edges, id)) throw new Error(`graph: two edges are called ${id}; give one an id`);
    if (Object.hasOwn(verts, id)) throw new Error(`graph: ${id} is both a vertex and an edge`);
    const f: Fields = {};
    for (const [k, v] of Object.entries(rest)) if (v !== undefined) setOwn(f, k, v);
    setOwn(edges, id, { from, to, f });
  }
  return { shape: "graph", ...(data.directed && { directed: true as const }), verts, edges };
}

/** Builds an adjacency list map from a {@link GraphStruct}. Undirected graphs emit both directions. */
export function adjacency(st: GraphStruct): Map<string, Arc[]> {
  const adj = new Map<string, Arc[]>(Object.keys(st.verts).map((v) => [v, []]));
  for (const [id, e] of Object.entries(st.edges)) {
    const f = e.f as Record<string, Scalar>;
    arcsOf(adj, e.from).push(Object.freeze({ ...f, id, to: e.to }));
    if (!st.directed) arcsOf(adj, e.to).push(Object.freeze({ ...f, id, to: e.from }));
  }
  return adj;
}

export function arcsOf(adj: Map<string, Arc[]>, u: string): Arc[] {
  const out = adj.get(u);
  if (!out) throw new Error(`graph: no vertex ${u}`);
  return out;
}

/** Returns an untracked graph reader with the same `out(u)` interface used by instrumented runs. */
export function plainGraph(data: GraphData): { out(u: string): Iterable<Arc> } {
  const adj = adjacency(graphStruct(data));
  return { out: (u) => arcsOf(adj, u) };
}
