import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// vite copies demo/public to the site root, so this is https://algo.shippit.live/preview.webp.
// shippit.live frames it in the algo node
describe("landing page preview", () => {
  it("is a webp where the registry points", () => {
    const image = readFileSync(new URL("../demo/public/preview.webp", import.meta.url));
    expect(image.toString("latin1", 0, 4)).toBe("RIFF");
    expect(image.toString("latin1", 8, 12)).toBe("WEBP");
  });
});
