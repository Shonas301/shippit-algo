declare module "virtual:builds" {
  import type { Build } from "../src/contract";
  import type { Module } from "../src/runtime";

  // one per file in algos/, keyed by file name. run: the instrumented code, compiled to commonjs, as a function
  export const builds: Record<string, { build: Build; run: Module }>;
}

// vite: a file's text as a string
declare module "*?raw" {
  const text: string;
  export default text;
}
