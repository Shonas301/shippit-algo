import { vi } from "vitest";
import { CASES } from "./cases";
import { conformance } from "./conformance";

// partition's `smaller` region names `i` above `let i`, so each tracer warns once. expected; any other warn still prints
const warn = console.warn;
vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => {
  if (!String(a[0]).startsWith("tracer: annotation smaller on span partition")) warn(...a);
});

for (const c of CASES) conformance(c);
