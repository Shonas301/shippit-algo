import type { Trace } from "./contract";
import { Store } from "./store";

/**
 * Replays a recorded {@link Trace} forward and backward over its own isolated
 * {@link Store}, without ever calling or re-executing the algorithm.
 */
export class Player {
  readonly store: Store;
  pos = 0;

  constructor(readonly trace: Trace) {
    this.store = Store.from(trace.init);
  }

  /** Applies the step at `pos` and advances by one. Returns `false` at the end. */
  next(): boolean {
    const step = this.trace.steps[this.pos];
    if (!step) return false;
    for (const op of step.ops) this.store.apply(op);
    this.pos++;
    return true;
  }

  /** Undoes the previous step in reverse op order and moves back by one. Returns `false` at step 0. */
  prev(): boolean {
    if (this.pos === 0) return false;
    this.pos--;
    const ops = this.trace.steps[this.pos].ops;
    for (let i = ops.length - 1; i >= 0; i--) this.store.undo(ops[i]);
    return true;
  }

  /** Seeks to step `n`, clamped to `[0, trace.steps.length]`. */
  seek(n: number): void {
    const to = Math.max(0, Math.min(Math.trunc(n), this.trace.steps.length));
    while (this.pos < to) this.next();
    while (this.pos > to) this.prev();
  }
}
