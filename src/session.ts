import ts from "typescript";
import type { Build } from "./contract";
import { type Module, Session as Runtime } from "./runtime";

// node side: the compiler lives here so the browser never loads it

export function compile(code: string): string {
  return ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

// compiled js as a function expression. the builds plugin writes this into the bundle as real code
export function moduleSource(js: string): string {
  return `function (exports, $) {\n${js}\n}`;
}

// node only: the same function the browser gets, made from the same text
export function toModule(js: string): Module {
  return new Function(`return ${moduleSource(js)}`)() as Module;
}

// compiles a module's typescript and evaluates it. `$` is the tracer for an
// instrumented module and absent for the display source
export function load(code: string, $?: unknown): Record<string, unknown> {
  const exports: Record<string, unknown> = {};
  toModule(compile(code))(exports, $);
  return exports;
}

// a runtime session that compiles its build's code itself
export class Session extends Runtime {
  constructor(build: Build, opts: { audit?: boolean } = {}) {
    super(build, toModule(compile(build.code)), opts);
  }
}
