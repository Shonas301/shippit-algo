# shippit-algo

algorithm visualizer for shippit.live. spike 1: the build transform and tracer, headless.

one typescript source produces a trace (an initial snapshot plus steps of reversible ops). nothing here draws anything yet.

- `pnpm test` runs the unit tests (store, directives, transform, tracer), the worked-example claims for quicksort and avl, and the six conformance tests over 13 cases: 7 quicksort inputs, 4 avl rotations, a 30-key avl session and a folded three-statement swap
  - all six conformance tests pass on all 13 cases (78 of 78). none fails, and none checks that seq item identity follows the values: tests 1, 3 and 6 compare values only
- `pnpm lint`, `pnpm typecheck`

the contract and the thinking behind it live in shippit-site's `.thinking/` (stream `algo-visualization`).
