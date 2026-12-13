import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain node script, no types
import { deployProblems } from "../scripts/check-deploy.mjs";
import { chromeTags } from "../src/chrome-tags";
import { renderHeaders } from "../src/headers";

const tag = (origin: string) => `<script src="${new URL(origin).origin}/chrome.js" defer></script>`;

// a built assets dir: two pages and _headers, all for one origin
function built(origin: string, opts: { headers?: boolean } = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "algo-deploy-"));
  mkdirSync(join(dir, "assets"));
  for (const page of ["index.html", "how.html"]) writeFileSync(join(dir, page), `<html><head>${tag(origin)}</head></html>`);
  if (opts.headers !== false) writeFileSync(join(dir, "_headers"), renderHeaders(origin));
  return dir;
}

describe("deployProblems", () => {
  it("passes a prod build", () => {
    expect(deployProblems(built("https://shippit.live"))).toEqual([]);
  });

  // the path guard in vite.config can be dodged (case, symlinks, a stale build). this checks what would ship
  it("refuses a build whose chrome is not https", () => {
    expect(deployProblems(built("http://localhost:8787")).join("\n")).toMatch(/not https/);
  });

  it("refuses a build without _headers", () => {
    expect(deployProblems(built("https://shippit.live", { headers: false })).join("\n")).toMatch(/_headers/);
  });

  it("refuses a page without the chrome", () => {
    const dir = built("https://shippit.live");
    writeFileSync(join(dir, "how.html"), "<html></html>");
    expect(deployProblems(dir).join("\n")).toMatch(/how\.html.*no chrome/);
  });

  it("matches the tag chromeTags writes", () => {
    expect(JSON.stringify(chromeTags("https://shippit.live"))).toContain("https://shippit.live/chrome.js");
  });
});
