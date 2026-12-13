#!/usr/bin/env node
// node scripts/check-deploy.mjs [dir]. checks the build wrangler is about to ship, not the path it came from:
// every page carries an https chrome, and _headers is there. dir defaults to wrangler.toml's assets dir
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CHROME = /<script src="([^"]*)\/chrome\.js"/g;

export function deployProblems(dir) {
  const problems = [];
  const headers = join(dir, "_headers");
  if (!existsSync(headers)) problems.push("_headers: missing, the build would ship with no csp");
  else for (const [, origin] of readFileSync(headers, "utf8").matchAll(/script-src[^;\n]*?(\S+)\/chrome\.js/g)) {
    if (!origin.startsWith("https://")) problems.push(`_headers: chrome origin ${origin} is not https`);
  }
  const pages = readdirSync(dir).filter((f) => f.endsWith(".html"));
  if (!pages.length) problems.push(`${dir}: no pages`);
  for (const page of pages) {
    const origins = [...readFileSync(join(dir, page), "utf8").matchAll(CHROME)].map((m) => m[1]);
    if (!origins.length) problems.push(`${page}: no chrome`);
    for (const origin of origins) if (!origin.startsWith("https://")) problems.push(`${page}: chrome origin ${origin} is not https`);
  }
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const assets = readFileSync(join(ROOT, "wrangler.toml"), "utf8").match(/^directory\s*=\s*"(.+?)"/m)?.[1];
  const dir = resolve(ROOT, process.argv[2] ?? assets ?? "");
  const problems = deployProblems(dir);
  if (problems.length) {
    console.error(`check-deploy: refusing ${dir}\n  ${problems.join("\n  ")}`);
    process.exit(1);
  }
  console.log(`check-deploy: ${dir} ok`);
}
