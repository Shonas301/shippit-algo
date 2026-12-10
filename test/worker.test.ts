import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

// the worker serves whatever vite writes. drift between the two ships an empty site
describe("worker config", () => {
  const toml = read("wrangler.toml");

  it("serves the directory vite builds into", () => {
    const outDir = read("vite.config.ts").match(/outDir:\s*"\.\.\/(.+?)"/)?.[1];
    const assets = toml.match(/^directory\s*=\s*"\.\/(.+?)"/m)?.[1];
    expect(outDir).toBe("dist/demo");
    expect(assets).toBe(outDir);
  });

  it("is static only, no script", () => {
    expect(toml).not.toMatch(/^main\s*=/m);
  });

  it("answers on algo.shippit.live", () => {
    expect(toml).toMatch(/pattern\s*=\s*"algo\.shippit\.live"\s*\ncustom_domain\s*=\s*true/);
  });

  it("deploys a build with the chrome pointed at prod", () => {
    const { scripts } = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
    expect(scripts.deploy).toMatch(/SHIPPIT_ORIGIN=\$\{SHIPPIT_ORIGIN:-https:\/\/shippit\.live\} vite build && wrangler deploy/);
  });
});
