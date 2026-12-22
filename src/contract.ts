/**
 * Trace contract shared by the build transform, tracer, store, player, and demo.
 *
 * A {@link Trace} captures an initial {@link Snapshot} of all tracked structures
 * plus a sequence of {@link Step}s. Each step carries reversible {@link Op}s so
 * the player can step forward and backward without re-running the algorithm.
 */

/** Identifier for a tracked structure (e.g. `"a"`, `"nodes"`, `"frame0"`, `"anno:0"`). */
export type StructId = string;

/** Storage shape of a tracked structure in the {@link Snapshot}. */
export type Shape = "seq" | "nodes" | "vars" | "keyed" | "graph";

/** Address pointing to a structure, an optional slot/key/element id, and an optional field. */
export type Loc = { s: StructId; k?: number | string; f?: string };

export type Scalar = number | string | boolean | null;

/** Encoded value stored inside a trace snapshot or step operation. */
export type Val =
  | Scalar
  | { $ref: Loc }
  | { $range: { s: StructId; from: number; to: number } } // half-open [from, to)
  | { $item: string } // an item id, wherever the item is now
  | { $rec: Fields } // a plain record, held by value
  | { $opaque: string };

/**
 * Element inside a `seq` structure. Each element has a stable `id` so moves
 * and swaps can be tracked across slots. When an item moves out of a slot, the
 * slot retains an `echo` carrying the value that was left behind.
 */
export type Item = { id: string; v: Val; echo?: true };

/** An {@link Item} lifted out of a `seq` slot into a frame local, remembering its source `from` slot. */
export type Held = Item & { from: Loc };

export type Fields = Record<string, Val>;
export type GraphEdge = { from: string; to: string; f: Fields };

/** Discriminated union of the five tracked structure shapes. */
export type Struct =
  | { shape: "seq"; items: Item[]; from?: Loc } // from: a slice's source seq and start index
  | { shape: "nodes"; els: Record<string, { cls: string; f: Fields }> }
  | { shape: "vars"; vals: Fields; held?: Record<string, Held> } // held: an item whose only home is that local
  | { shape: "keyed"; vals: Fields } // a map, or a set whose members map to true. keys are String(k)
  // vertex ids and edge ids share Loc.k. the algorithm only reads it
  | { shape: "graph"; directed?: true; verts: Record<string, Fields>; edges: Record<string, GraphEdge> };

export type Snapshot = Record<StructId, Struct>;

/**
 * The nine reversible store operations. Every op carries enough prior state
 * (`was`, `prev`, `echo`, `lifted`) for `Store.undo` to invert it cleanly.
 */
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

/** One recorded execution step referencing a source {@link Range} and {@link SpanInst}. */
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

/** Runtime instance of a function call or action span. */
export type SpanInst = {
  id: number;
  parent: number | null;
  def: number;
  args: Val[];
  scope: Loc[];
  frame: StructId;
};

/** Character offset span `[start, end)` in the stripped display source. */
export type Range = { id: number; start: number; end: number; anchor: string };

/** Static metadata for a traced function or `@action`. */
export type SpanDef = { id: number; name: string; kind: "action" | "call"; range: number; params: string[] };

/** Complete trace produced by running one `@action` on a {@link Session}. */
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

/** Output of the build transform handed to the runtime or bundled for the browser. */
export type Build = {
  name: string;
  source: string; // the file as written, directives and all
  lines: number[]; // display line -> source line, 0-based
  display: string; // directives stripped; what the code panel shows
  code: string; // instrumented typescript
  ranges: Range[];
  spans: SpanDef[];
  sourceHash: string; // sha256 of display
  actions: string[];
  classes: string[];
};
