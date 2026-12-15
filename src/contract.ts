// the trace contract, spike 1 subset. see the plan's departure table
export type StructId = string;
export type Shape = "seq" | "nodes" | "vars" | "keyed" | "graph";

// structure + address + optional field
export type Loc = { s: StructId; k?: number | string; f?: string };

export type Scalar = number | string | boolean | null;
export type Val =
  | Scalar
  | { $ref: Loc }
  | { $range: { s: StructId; from: number; to: number } } // half-open
  | { $item: string } // an item id, wherever the item is now
  | { $rec: Fields } // a plain record, held by value
  | { $opaque: string };

export type Item = { id: string; v: Val; echo?: true }; // echo: what a moved item left behind
export type Held = Item & { from: Loc }; // from: the seq slot it was lifted out of
export type Fields = Record<string, Val>;
export type GraphEdge = { from: string; to: string; f: Fields };

export type Struct =
  | { shape: "seq"; items: Item[]; from?: Loc } // from: a slice's source seq and start index
  | { shape: "nodes"; els: Record<string, { cls: string; f: Fields }> }
  | { shape: "vars"; vals: Fields; held?: Record<string, Held> } // held: an item whose only home is that local
  | { shape: "keyed"; vals: Fields } // a map, or a set whose members map to true. keys are String(k)
  // vertex ids and edge ids share Loc.k. the algorithm only reads it
  | { shape: "graph"; directed?: true; verts: Record<string, Fields>; edges: Record<string, GraphEdge> };

export type Snapshot = Record<StructId, Struct>;

export type Op =
  | { o: "new"; s: StructId; shape: Shape; from?: Loc } // from: as on a seq
  | { o: "drop"; s: StructId; was: Struct }
  | { o: "add"; at: Loc; cls: string; v: Fields }
  | { o: "rm"; at: Loc; cls: string; was: Fields }
  // no `was`: the key was absent. no `v`: the key is removed. item: the slot's item is replaced
  | { o: "set"; at: Loc; v?: Val; was?: Val; item?: Item; prev?: Item }
  | { o: "swap"; a: Loc; b: Loc }
  | { o: "ins"; at: Loc; item: Item }
  | { o: "del"; at: Loc; was: Item | Held } // a held item keeps its `from`
  // between seq slots and locals. a seq `to` loses `was`, a seq `from` gets `echo`; a local only holds or lets go.
  // lifted: out of a local, the slot the item had left, so undo can hold it again
  | { o: "move"; from: Loc; to: Loc; was?: Item; echo?: Item; lifted?: Loc };

export type Step = {
  at: number; // range id
  span: number; // span instance id
  kind: "stmt" | "test" | "enter" | "exit";
  result?: boolean;
  reads: Loc[];
  writes: Loc[];
  ops: Op[];
  note?: string;
  t: number; // tick of the event that closed the step
};

export type SpanInst = {
  id: number;
  parent: number | null;
  def: number;
  args: Val[];
  scope: Loc[];
  frame: StructId;
};

export type Range = { id: number; start: number; end: number; anchor: string };
export type SpanDef = { id: number; name: string; kind: "action" | "call"; range: number; params: string[] };

export type Trace = {
  v: 1;
  algo: { id: string; sourceHash: string };
  action: { name: string; args: Val[] };
  seed: number;
  source: { files: { name: string; text: string }[]; ranges: Range[]; spans: SpanDef[] };
  init: Snapshot;
  steps: Step[];
  spans: SpanInst[];
};

// what the transform hands to the runtime
export type Build = {
  name: string;
  display: string; // directives stripped; what the code panel shows
  code: string; // instrumented typescript
  ranges: Range[];
  spans: SpanDef[];
  sourceHash: string; // sha256 of display
  actions: string[];
  classes: string[];
};
