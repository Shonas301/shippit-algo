import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { chromeTags } from "./src/chrome-tags";
import { insecureDeploy, renderHeaders } from "./src/headers";
import { compile, moduleSource } from "./src/session";
import { transform } from "./src/transform";

const ALGOS = fileURLToPath(new URL("./algos/", import.meta.url));
// what wrangler.toml deploys. a non-https chrome origin never builds into it
const DEPLOY = fileURLToPath(new URL("./dist/demo/", import.meta.url));
const ID = "virtual:builds";
const RESOLVED = "\0" + ID;

// runs the build transform over algos/ at dev and build time, so the browser gets builds and compiled js, never the compiler.
// each module ships as a function in the bundle, not a string to eval, so the csp needs no 'unsafe-eval'
function builds(): Plugin {
  return {
    name: "shippit-algo-builds",
    resolveId: (id) => (id === ID ? RESOLVED : null),
    load(id) {
      if (id !== RESOLVED) return null;
      const out: string[] = [];
      for (const file of readdirSync(ALGOS).filter((f) => f.endsWith(".ts")).sort()) {
        const path = ALGOS + file;
        this.addWatchFile(path);
        const name = file.replace(/\.ts$/, "");
        const build = transform(name, readFileSync(path, "utf8"));
        out.push(`${JSON.stringify(name)}: { build: ${JSON.stringify(build)}, run: ${moduleSource(compile(build.code))} }`);
      }
      return `export const builds = {\n${out.join(",\n")}\n};\n`;
    },
    handleHotUpdate({ file, server }) {
      if (!file.startsWith(ALGOS)) return;
      const mod = server.moduleGraph.getModuleById(RESOLVED);
      if (mod) server.moduleGraph.invalidateModule(mod);
      server.ws.send({ type: "full-reload" });
      return [];
    },
  };
}

// shippit-site's `pnpm dev` sets SHIPPIT_ORIGIN and PORT. without the origin the demo stands alone, no chrome.
// a build also gets _headers, its csp allowing chrome.js from that same origin
function chrome(): Plugin {
  const origin = process.env.SHIPPIT_ORIGIN;
  if (!origin) console.warn("demo: SHIPPIT_ORIGIN is not set, serving without the shippit chrome");
  return {
    name: "shippit-chrome",
    configResolved(config) {
      // before anything is written: `pnpm worker` builds to dist/local, so a localhost build never sits where deploy looks
      if (config.command === "build" && insecureDeploy(origin, resolve(config.root, config.build.outDir), DEPLOY)) {
        throw new Error(`demo: SHIPPIT_ORIGIN ${origin} is not https, refusing to build it into dist/demo`);
      }
    },
    transformIndexHtml: () => (origin ? chromeTags(origin) : []),
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "_headers", source: renderHeaders(origin) });
    },
  };
}

export default defineConfig({
  root: "demo",
  plugins: [builds(), chrome()],
  // the tracer records a node's class by cls.name. minifying must not rename the algos' classes
  // and readable locals: tracer diagnostics name them (a tdz error says which one)
  esbuild: { keepNames: true, minifyIdentifiers: false },
  server: { port: Number(process.env.PORT) || 8788, strictPort: true },
  build: {
    outDir: "../dist/demo",
    emptyOutDir: true,
    // two pages: the visualizer and the how-it-works walkthrough
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL("./demo/index.html", import.meta.url)),
        how: fileURLToPath(new URL("./demo/how.html", import.meta.url)),
      },
    },
  },
});
