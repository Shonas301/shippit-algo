# shippit-algo

algorithm visualizer for shippit.live. spike 1: the build transform and tracer, headless.

one typescript source produces a trace (an initial snapshot plus steps of reversible ops). nothing here draws anything yet.

- `pnpm test` runs the unit tests and the six conformance tests over quicksort and avl insert
- `pnpm lint`, `pnpm typecheck`

the contract and the thinking behind it live in shippit-site's `.thinking/` (stream `algo-visualization`).
