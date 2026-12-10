import { describe, expect, it } from "vitest";
import { chromeTags } from "../src/chrome-tags";

describe("chromeTags", () => {
  it("loads chrome.js from the given origin, deferred, in the head", () => {
    const [script] = chromeTags("http://localhost:8787");
    expect(script).toEqual({
      tag: "script",
      attrs: { src: "http://localhost:8787/chrome.js", defer: true },
      injectTo: "head",
    });
  });

  it("puts <shippit-chrome> first in the body with a fallback link home", () => {
    const [, bar] = chromeTags("https://shippit.live");
    expect(bar.tag).toBe("shippit-chrome");
    expect(bar.injectTo).toBe("body-prepend");
    expect(bar.children).toMatchObject([{ tag: "a", attrs: { href: "https://shippit.live" } }]);
  });

  it("normalizes a trailing slash", () => {
    const [script] = chromeTags("https://shippit.live/");
    expect(script.attrs?.src).toBe("https://shippit.live/chrome.js");
  });

  it("throws on an origin that is not a url", () => {
    expect(() => chromeTags("shippit.live")).toThrow();
  });
});
