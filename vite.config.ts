import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { chromeTags } from "./src/chrome-tags";
import { compile } from "./src/session";
import { transform } from "./src/transform";

const ALGOS = fileURLToPath(new URL("./algos/", import.meta.url));
const ID = "virtual:builds";
const RESOLVED = "\0" + ID;

// runs the build transform over algos/ at dev and build time, so the browser gets builds and compiled js, never the compiler
function builds(): Plugin {
  return {
    name: "shippit-algo-builds",
    resolveId: (id) => (id === ID ? RESOLVED : null),
    load(id) {
      if (id !== RESOLVED) return null;
      const out: Record<string, unknown> = {};
      for (const file of readdirSync(ALGOS).filter((f) => f.endsWith(".ts")).sort()) {
        const path = ALGOS + file;
        this.addWatchFile(path);
        const name = file.replace(/\.ts$/, "");
        const build = transform(name, readFileSync(path, "utf8"));
        out[name] = { build, js: compile(build.code) };
      }
      return `export const builds = ${JSON.stringify(out)};\n`;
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

// shippit-site's `pnpm dev` sets SHIPPIT_ORIGIN and PORT. without the origin the demo stands alone, no chrome
function chrome(): Plugin {
  const origin = process.env.SHIPPIT_ORIGIN;
  if (!origin) console.warn("demo: SHIPPIT_ORIGIN is not set, serving without the shippit chrome");
  return {
    name: "shippit-chrome",
    transformIndexHtml: () => (origin ? chromeTags(origin) : []),
  };
}

export default defineConfig({
  root: "demo",
  plugins: [builds(), chrome()],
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
