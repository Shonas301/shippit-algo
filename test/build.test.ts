import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { build, type Rollup } from "vite";
import { renderHeaders } from "../src/headers";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const configFile = ROOT + "vite.config.ts";

// a full vite build, kept in memory. the plugins read SHIPPIT_ORIGIN when the config loads
async function bundle(origin: string | undefined, outDir?: string): Promise<Rollup.OutputBundle[string][]> {
  const prev = process.env.SHIPPIT_ORIGIN;
  if (origin === undefined) delete process.env.SHIPPIT_ORIGIN;
  else process.env.SHIPPIT_ORIGIN = origin;
  try {
    const out = await build({ configFile, logLevel: "silent", build: { write: false, ...(outDir && { outDir }) } });
    return (Array.isArray(out) ? out : [out as Rollup.RollupOutput]).flatMap((o) => o.output);
  } finally {
    if (prev === undefined) delete process.env.SHIPPIT_ORIGIN;
    else process.env.SHIPPIT_ORIGIN = prev;
  }
}

const text = (f: Rollup.OutputBundle[string]) => (f.type === "chunk" ? f.code : String(f.source));

describe("prod build", () => {
  let files: Rollup.OutputBundle[string][];
  beforeAll(async () => {
    files = await bundle("https://shippit.live");
  }, 60_000);

  it("emits _headers at the root of the assets dir", () => {
    const headers = files.find((f) => f.fileName === "_headers");
    expect(headers && text(headers)).toBe(renderHeaders("https://shippit.live"));
  });

  it("ships no eval to the browser, so the csp needs no 'unsafe-eval'", () => {
    const js = files.filter((f) => f.fileName.endsWith(".js"));
    expect(js.length).toBeGreaterThan(0);
    // boolean, not toMatch: a failure would print the whole bundle
    for (const f of js) expect(/\bnew Function\b|\bFunction\(|\beval\(/.test(text(f)), f.fileName).toBe(false);
  });

  // the tracer records cls.name, so a minified `class e` would put "e" in the browser's traces
  it("keeps the algos' class names through minification", () => {
    const js = files.filter((f) => f.fileName.endsWith(".js")).map(text).join("\n");
    for (const cls of ["Node", "Tree"]) {
      // esbuild's keepNames: `__name(m, "Node")`, the helper itself minified
      expect(new RegExp(`[\\w$]+\\([\\w$]+,\\s*"${cls}"\\)`).test(js), cls).toBe(true);
    }
  });

  it("never bundles the typescript compiler", () => {
    const js = files.filter((f) => f.fileName.endsWith(".js"));
    for (const f of js) expect(/transpileModule|createSourceFile/.test(text(f)), f.fileName).toBe(false);
  });
});

describe("deploy guard", () => {
  afterEach(() => delete process.env.SHIPPIT_ORIGIN);

  it("refuses a non-https chrome origin built into dist/demo", async () => {
    await expect(bundle("http://localhost:8787")).rejects.toThrow(/https/);
  }, 60_000);

  it("builds a local origin into dist/local", async () => {
    const files = await bundle("http://localhost:8787", "../dist/local");
    const headers = files.find((f) => f.fileName === "_headers");
    expect(headers && text(headers)).toContain("http://localhost:8787/chrome.js");
  }, 60_000);
});
