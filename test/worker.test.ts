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

  it("answers on its custom domain only, no workers.dev or preview urls", () => {
    expect(toml).toMatch(/^workers_dev\s*=\s*false$/m);
    expect(toml).toMatch(/^preview_urls\s*=\s*false$/m);
  });

  it("answers on algo.shippit.live", () => {
    expect(toml).toMatch(/pattern\s*=\s*"algo\.shippit\.live"\s*\ncustom_domain\s*=\s*true/);
  });

  it("deploys a build with the chrome pointed at prod", () => {
    const { scripts } = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
    expect(scripts.deploy).toMatch(/SHIPPIT_ORIGIN=\$\{SHIPPIT_ORIGIN:-https:\/\/shippit\.live\} vite build && /);
  });

  // a localhost chrome origin never lands in dist/demo, where deploy looks
  it("builds and serves the local worker from dist/local", () => {
    const { scripts } = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
    expect(scripts.worker).toMatch(/vite build --outDir \.\.\/dist\/local && wrangler dev --assets \.\/dist\/local /);
  });

  it("names the deploy script, not pnpm's built-in deploy", () => {
    expect(toml).not.toMatch(/`pnpm deploy`/);
  });
});

// the vite guard and wrangler must agree on where a deploy reads from
describe("deploy dir", () => {
  it("the vite guard watches the dir wrangler deploys", () => {
    const guarded = read("vite.config.ts").match(/const DEPLOY = .*"\.\/(.+?)\/?"/)?.[1];
    const assets = read("wrangler.toml").match(/^directory\s*=\s*"\.\/(.+?)"/m)?.[1];
    expect(guarded).toBe(assets);
  });

  it("checks the built artifact before wrangler deploy", () => {
    const { scripts } = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
    expect(scripts.deploy).toMatch(/vite build && node scripts\/check-deploy\.mjs && wrangler deploy$/);
  });
});
