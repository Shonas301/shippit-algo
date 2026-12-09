import ts from "typescript";
import type { Build } from "./contract";
import { evaluate, Session as Runtime } from "./runtime";

// node side: the compiler lives here so the browser never loads it

export function compile(code: string): string {
  return ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

// compiles a module's typescript and evaluates it. `$` is the tracer for an
// instrumented module and absent for the display source
export function load(code: string, $?: unknown): Record<string, unknown> {
  return evaluate(compile(code), $);
}

// a runtime session that compiles its build's code itself
export class Session extends Runtime {
  constructor(build: Build, opts: { audit?: boolean } = {}) {
    super(build, compile(build.code), opts);
  }
}
