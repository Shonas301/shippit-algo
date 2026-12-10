declare module "virtual:builds" {
  import type { Build } from "../src/contract";

  // one per file in algos/, keyed by file name. js: the instrumented code as commonjs
  export const builds: Record<string, { build: Build; js: string }>;
}

// vite: a file's text as a string
declare module "*?raw" {
  const text: string;
  export default text;
}
