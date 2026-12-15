import { describe, expect, it } from "vitest";
import { adjacency, graphStruct, plainGraph, type GraphData } from "../src/graph";

const TRI: GraphData = {
  vertices: { A: { x: 0, y: 0 }, B: { x: 1, y: 0 }, C: { x: 0, y: 1 } },
  edges: [
    { from: "A", to: "B", w: 4 },
    { from: "B", to: "C", w: 1 },
  ],
};

describe("graph data", () => {
  it("names an edge after its ends, with its other fields apart", () => {
    expect(graphStruct(TRI)).toEqual({
      shape: "graph",
      verts: { A: { x: 0, y: 0 }, B: { x: 1, y: 0 }, C: { x: 0, y: 1 } },
      edges: { "A-B": { from: "A", to: "B", f: { w: 4 } }, "B-C": { from: "B", to: "C", f: { w: 1 } } },
    });
    expect(Object.keys(graphStruct({ ...TRI, directed: true }).edges)).toEqual(["A>B", "B>C"]);
  });

  it("an undirected edge is an arc out of both ends, in edge order", () => {
    const g = plainGraph(TRI);
    expect([...g.out("B")]).toEqual([
      { id: "A-B", to: "A", w: 4 },
      { id: "B-C", to: "C", w: 1 },
    ]);
    expect([...g.out("C")]).toEqual([{ id: "B-C", to: "B", w: 1 }]);
  });

  it("a directed edge is an arc out of its tail only", () => {
    const adj = adjacency(graphStruct({ ...TRI, directed: true }));
    expect(adj.get("A")).toEqual([{ id: "A>B", to: "B", w: 4 }]);
    expect(adj.get("B")).toEqual([{ id: "B>C", to: "C", w: 1 }]);
    expect(adj.get("C")).toEqual([]);
  });

  it("throws on a bad graph and on an unknown vertex", () => {
    expect(() => graphStruct({ vertices: { A: {} }, edges: [{ from: "A", to: "Z" }] })).toThrow(/vertex Z/);
    expect(() => graphStruct({ vertices: { A: {}, B: {} }, edges: [{ from: "A", to: "B" }, { from: "A", to: "B" }] })).toThrow(/two edges/);
    expect(() => graphStruct({ vertices: { A: {}, B: {}, "A-B": {} }, edges: [{ from: "A", to: "B" }] })).toThrow(/both a vertex and an edge/);
    expect(() => plainGraph(TRI).out("Z")).toThrow(/no vertex Z/);
  });

  it.each(["constructor", "__proto__", "toString"])("a vertex, an edge and a field can be called %s", (k) => {
    const st = graphStruct({
      vertices: Object.fromEntries([[k, { x: 1 }], ["B", { x: 2 }]]),
      edges: [{ from: k, to: "B", ...Object.fromEntries([[k, 7]]) }],
    });
    expect(Object.keys(st.verts)).toEqual([k, "B"]);
    expect(st.verts[k]).toEqual({ x: 1 });
    expect(Object.entries(st.edges[`${k}-B`].f)).toEqual([[k, 7]]);
    const named = graphStruct({ vertices: { A: {}, B: {} }, edges: [{ id: k, from: "A", to: "B" }] });
    expect(Object.keys(named.edges)).toEqual([k]);
    expect(plainGraph({ vertices: { A: {}, B: {} }, edges: [{ id: k, from: "A", to: "B" }] }).out("A")).toEqual([{ id: k, to: "B" }]);
  });
});
