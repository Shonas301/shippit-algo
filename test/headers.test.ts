import { describe, expect, it } from "vitest";
import { insecureDeploy, renderHeaders } from "../src/headers";

const lines = (text: string) => text.trimEnd().split("\n");
const header = (text: string, name: string) =>
  lines(text)
    .find((l) => l.trimStart().startsWith(`${name}:`))
    ?.split(": ")
    .slice(1)
    .join(": ");

describe("renderHeaders", () => {
  it("covers every path, one indented header per line", () => {
    const [path, ...rest] = lines(renderHeaders("https://shippit.live"));
    expect(path).toBe("/*");
    for (const l of rest) expect(l).toMatch(/^ {2}[A-Za-z-]+: \S/);
  });

  it("allows chrome.js from the shippit origin and nothing else off-site but fonts", () => {
    expect(header(renderHeaders("https://shippit.live"), "Content-Security-Policy")).toBe(
      "default-src 'none'; script-src 'self' https://shippit.live/chrome.js; " +
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; " +
        "img-src 'self' data:; connect-src 'self'; form-action 'none'; base-uri 'none'; object-src 'none'; " +
        "frame-ancestors 'none'",
    );
  });

  it("normalizes the origin the way the chrome tags do", () => {
    expect(header(renderHeaders("http://localhost:8787/"), "Content-Security-Policy")).toContain(
      "script-src 'self' http://localhost:8787/chrome.js;",
    );
  });

  it("drops the chrome entry without an origin", () => {
    expect(header(renderHeaders(), "Content-Security-Policy")).toContain("script-src 'self';");
  });

  it("never allows eval", () => {
    expect(renderHeaders("https://shippit.live")).not.toContain("unsafe-eval");
  });

  it("sends the fixed headers", () => {
    const text = renderHeaders("https://shippit.live");
    expect(header(text, "X-Frame-Options")).toBe("DENY");
    expect(header(text, "X-Content-Type-Options")).toBe("nosniff");
    expect(header(text, "Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(header(text, "Permissions-Policy")).toBe(
      "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
    );
    expect(header(text, "Strict-Transport-Security")).toBe("max-age=31536000; includeSubDomains");
  });

  it("throws on an origin that is not a url", () => {
    expect(() => renderHeaders("shippit.live")).toThrow();
  });
});

describe("insecureDeploy", () => {
  const deploy = "/repo/dist/demo";

  it("refuses a non-https chrome origin built into the deploy dir", () => {
    expect(insecureDeploy("http://localhost:8787", "/repo/dist/demo", deploy)).toBe(true);
    expect(insecureDeploy("http://localhost:8787", "/repo/dist/demo/", deploy)).toBe(true);
  });

  it("allows https into the deploy dir", () => {
    expect(insecureDeploy("https://shippit.live", "/repo/dist/demo", deploy)).toBe(false);
  });

  it("allows a local origin anywhere else", () => {
    expect(insecureDeploy("http://localhost:8787", "/repo/dist/local", deploy)).toBe(false);
  });

  it("allows no chrome at all", () => {
    expect(insecureDeploy(undefined, "/repo/dist/demo", deploy)).toBe(false);
  });
});
