import { CASES, muteExpectedWarn } from "./cases";
import { conformance } from "./conformance";

// partition's `smaller` warn is expected; see muteExpectedWarn
muteExpectedWarn();

for (const c of CASES) conformance(c);
