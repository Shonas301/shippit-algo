import type { Build, Trace } from "./contract";
import type { Arc, GraphData } from "./graph";
import type { Plain } from "./store";
import { Tracer, type Ctor } from "./tracer";

// browser-safe: never loads the compiler, never evals. the builds plugin ships each compiled module as this function

// a compiled commonjs module. `$` is the tracer for an instrumented module and absent for the display source
export type Module = (exports: Record<string, unknown>, $?: unknown) => void;

// one living set of structures and the actions run over it
export class Session {
  readonly tracer: Tracer;
  readonly mod: Record<string, unknown>;
  returned: unknown; // what the last action returned

  constructor(
    readonly build: Build,
    run: Module,
    opts: { audit?: boolean } = {},
  ) {
    this.tracer = new Tracer(build.spans, opts);
    this.mod = {};
    run(this.mod, this.tracer);
  }

  seq<T>(name: string, values: T[]): T[] {
    return this.tracer.seq(name, values);
  }

  // a read-only graph, in the store from the start
  graph(name: string, data: GraphData): { out(u: string): Iterable<Arc> } {
    return this.tracer.graph(name, data);
  }

  create(cls: string, ...args: unknown[]): object {
    if (!this.build.classes.includes(cls)) throw new Error(`session: ${cls} is not a class of ${this.build.name}`);
    return this.tracer.new(this.mod[cls] as Ctor, args);
  }

  run(action: string, args: unknown[]): Trace {
    if (!this.build.actions.includes(action)) {
      throw new Error(`session: ${action} is not an @action of ${this.build.name}`);
    }
    const init = this.tracer.begin();
    this.returned = undefined;
    try {
      this.returned = (this.mod[action] as (...a: unknown[]) => unknown)(...args);
    } finally {
      this.tracer.finish();
    }
    return {
      v: 1,
      algo: { id: this.build.name, sourceHash: this.build.sourceHash },
      action: { name: action, args: args.map((a) => this.tracer.encode(a)) },
      seed: 0,
      source: {
        files: [{ name: this.build.name, text: this.build.display }],
        ranges: this.build.ranges,
        spans: this.build.spans,
      },
      init,
      steps: this.tracer.steps,
      spans: this.tracer.spans,
    };
  }

  get audits(): Plain[] {
    return this.tracer.audits;
  }

  real(): Plain {
    return this.tracer.real();
  }
}
