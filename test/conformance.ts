import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Snapshot, StructId, Trace } from "../src/contract";
import { Player } from "../src/player";
import { Session, load } from "../src/session";
import { project } from "../src/store";
import { transform } from "../src/transform";
import type { Case } from "./cases";

const isAnno = (s: StructId): boolean => s.startsWith("anno:");
// what the audit can't see from outside: frames and annotations
const hidden = (s: StructId): boolean => isAnno(s) || s.startsWith("frame");
const keep = (snap: Snapshot): Snapshot => Object.fromEntries(Object.entries(snap).filter(([s]) => !isAnno(s)));

function endIds(trace: Trace, s: StructId): string[] {
  const p = new Player(trace);
  while (p.next());
  const st = p.store.struct(s);
  if (st.shape !== "seq") throw new Error(`${s} is not a seq`);
  return st.items.map((i) => i.id);
}

function record(c: Case, directives: boolean) {
  const build = transform(c.name, c.source, { directives });
  const session = new Session(build, { audit: true });
  const calls = c.script(session);
  const runs = calls.map((call) => {
    const trace = session.run(call.action, call.args);
    return { trace, audits: session.audits, real: session.real(), returned: session.returned };
  });
  return { build, calls, runs };
}

function statesByTick(trace: Trace): { t: number; state: Snapshot }[] {
  const p = new Player(trace);
  const out: { t: number; state: Snapshot }[] = [];
  while (p.next()) out.push({ t: trace.steps[p.pos - 1].t, state: keep(p.store.snapshot()) });
  return out;
}

// the seven things that must hold, per the contract, as defined for spike 1
export function conformance(c: Case): void {
  describe(`conformance: ${c.name}`, () => {
    it("1 replay: init plus all ops is the real structure", () => {
      for (const run of record(c, true).runs) {
        const p = new Player(run.trace);
        while (p.next());
        expect(project(p.store.snapshot(), hidden)).toEqual(run.real);
      }
    });

    it("2 reversible: apply then undo any step is the identity", () => {
      for (const run of record(c, true).runs) {
        const p = new Player(run.trace);
        for (let n = 0; n < run.trace.steps.length; n++) {
          const before = p.store.snapshot();
          p.next();
          p.prev();
          expect(p.store.snapshot(), `step ${n}`).toEqual(before);
          p.next();
        }
        while (p.prev());
        expect(p.store.snapshot()).toEqual(run.trace.init);
      }
    });

    it("3 ops are enough: after every step the mirror is the real structure", () => {
      for (const run of record(c, true).runs) {
        expect(run.audits.length).toBe(run.trace.steps.length);
        const p = new Player(run.trace);
        for (let n = 0; n < run.trace.steps.length; n++) {
          p.next();
          expect(project(p.store.snapshot(), hidden), `step ${n}`).toEqual(run.audits[n]);
        }
      }
    });

    it("4 the code is the code: ranges resolve, the hash matches, the plain run agrees", () => {
      const { build, calls, runs } = record(c, true);
      for (const { trace } of runs) {
        const text = trace.source.files[0].text;
        expect(createHash("sha256").update(text).digest("hex")).toBe(trace.algo.sourceHash);
        expect(text).not.toMatch(/@(action|step|fold|role|region|inline)\b/);
        for (const step of trace.steps) {
          const r = trace.source.ranges[step.at];
          expect(r, `range ${step.at}`).toBeDefined();
          expect(text.slice(r.start, r.end).trim()).not.toBe("");
        }
      }
      expect(c.result(calls[0].args, runs[runs.length - 1].returned)).toEqual(c.plain(load(build.display)));
    });

    it("5 deterministic: the same inputs give the same trace", () => {
      const once = JSON.stringify(record(c, true).runs.map((r) => r.trace));
      const again = JSON.stringify(record(c, true).runs.map((r) => r.trace));
      expect(again).toBe(once);
    });

    it("6 undirected validity: directives never change state, item ids included", () => {
      const coarse = record(c, true);
      const fine = record(c, false);
      expect(fine.build.display).toBe(coarse.build.display);
      expect(fine.build.ranges).toEqual(coarse.build.ranges);
      coarse.runs.forEach((run, i) => {
        const bare = fine.runs[i];
        const fineStates = statesByTick(bare.trace);
        const start = keep(bare.trace.init);
        for (const at of statesByTick(run.trace)) {
          const upto = fineStates.filter((s) => s.t <= at.t);
          expect(at.state, `tick ${at.t}`).toEqual(upto.length ? upto[upto.length - 1].state : start);
        }
        expect(run.real).toEqual(bare.real);
      });
    });

    if (c.oracle) {
      const oracle = c.oracle;
      it.each([true, false])("7a identity: ids at the end match the boxed run (directives %s)", (directives) => {
        const { build, runs } = record(c, directives);
        expect(endIds(runs[runs.length - 1].trace, c.seq ?? "a")).toEqual(oracle(load(build.display)));
      });
    }

    // every item id that is somewhere: in a seq, or held by a local
    const everywhere = (p: Player): string[] =>
      Object.values(p.store.structs).flatMap((st) =>
        st.shape === "seq" ? st.items.map((i) => i.id) : st.shape === "vars" ? Object.values(st.held ?? {}).map((i) => i.id) : [],
      );

    it("7b conservation: item ids are unique across every seq and local after every step", () => {
      for (const run of record(c, true).runs) {
        const p = new Player(run.trace);
        for (let n = 0; p.next(); n++) {
          const ids = everywhere(p);
          expect(new Set(ids).size, `step ${n}`).toBe(ids.length);
        }
      }
    });

    if (c.oracle && c.conserves !== false) {
      it.each([true, false])("7c nothing vanishes: every item is somewhere after every step (directives %s)", (directives) => {
        for (const run of record(c, directives).runs) {
          const p = new Player(run.trace);
          const start = everywhere(p).filter((id) => !id.includes("~"));
          for (let n = 0; p.next(); n++) {
            const now = new Set(everywhere(p));
            expect(start.filter((id) => !now.has(id)), `step ${n}`).toEqual([]);
          }
        }
      });
    }
  });
}
