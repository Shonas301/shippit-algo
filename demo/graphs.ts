import type { GraphData } from "../src/graph";

// the teaching graph. positions are the data's own, in grid units; a scene scales them.
// from A it has three stale queue entries (B at 4, E at 12, H at 18) and one tie (F by D or by G)
export const TEACHING: GraphData = {
  vertices: {
    A: { x: 0, y: 1 },
    B: { x: 1, y: 0 },
    C: { x: 1, y: 2 },
    D: { x: 2, y: 0 },
    E: { x: 2, y: 2 },
    F: { x: 3, y: 0 },
    G: { x: 3, y: 2 },
    H: { x: 4, y: 1 },
  },
  edges: [
    { from: "A", to: "B", w: 4 },
    { from: "A", to: "C", w: 2 },
    { from: "B", to: "C", w: 1 },
    { from: "B", to: "D", w: 5 },
    { from: "C", to: "E", w: 10 },
    { from: "D", to: "E", w: 2 },
    { from: "D", to: "F", w: 6 },
    { from: "E", to: "G", w: 3 },
    { from: "F", to: "G", w: 1 },
    { from: "F", to: "H", w: 2 },
    { from: "G", to: "H", w: 5 },
  ],
};
