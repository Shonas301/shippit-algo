import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { Session } from "../src/session";
import { transform } from "../src/transform";
import { CASES } from "./cases";

// the instrumented code and every trace of every case, hashed. one changed byte fails here.
// UPDATE_GOLDEN=1 adds entries for cases that have none; it never rewrites one that is there
const FILE = fileURLToPath(new URL("./golden.json", import.meta.url));
const sha = (s: string): string => createHash("sha256").update(s).digest("hex");

function now(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const c of CASES) {
    for (const directives of [true, false]) {
      const build = transform(c.name, c.source, { directives });
      const session = new Session(build);
      const traces = c.script(session).map((call) => session.run(call.action, call.args));
      out[`${c.name} | directives ${directives ? "on" : "off"}`] = sha(JSON.stringify({ code: build.code, traces }));
    }
  }
  return out;
}

const got = now();
let have: Record<string, string> = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {};
const missing = Object.keys(got).filter((k) => !(k in have));
if (process.env.UPDATE_GOLDEN && missing.length) {
  have = { ...have, ...Object.fromEntries(missing.map((k) => [k, got[k]])) };
  writeFileSync(FILE, JSON.stringify(have, null, 2) + "\n");
  console.warn(`golden: added ${missing.length} entries`);
}

describe("golden traces", () => {
  it("every case has an entry", () => {
    expect(Object.keys(got).filter((k) => !(k in have))).toEqual([]);
  });
  it("no entry is left without a case", () => {
    expect(Object.keys(have).filter((k) => !(k in got))).toEqual([]);
  });
  it.each(Object.keys(have))("%s is byte-identical", (key) => {
    expect(got[key]).toBe(have[key]);
  });
});
