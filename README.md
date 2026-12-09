# shippit-algo

algorithm visualizer for shippit.live. spikes 1 and 2: the build transform and tracer, headless.

one typescript source produces a trace (an initial snapshot plus steps of reversible ops). nothing here draws anything yet.

- `pnpm test` runs the unit tests (store, directives, transform, tracer), the worked-example claims for quicksort, avl and item identity, and the conformance tests over 23 cases: 8 quicksort inputs, 4 insertion sort, 5 merge sort, 4 avl rotations, a 30-key avl session and a folded three-statement swap
  - seven conformance tests per case; 7a (item ids at the end match the untransformed source run on boxed values) runs with directives on and off on the 18 seq cases. 197 of 197 pass
  - test 6, 7a and 7b compare item ids, not just values. tests 1 and 3 compare values against the real structure
- `pnpm lint`, `pnpm typecheck`

how identity works (spike 2): the transform marks pure transfers (an element read, a local, a ternary or destructuring pair of those). a seq write that carries an item moves it there, and the slot it left keeps an echo of its value. a computed write keeps the slot's item. `slice` moves the items into a new seq owned by the slicing frame.

limits: values passed through a return or a call argument carry no identity; a destructuring with a local target is not marked; a call inside a destructuring source can drop its tokens; a slice that outlives its frame throws.

the contract and the thinking behind it live in shippit-site's `.thinking/` (stream `algo-visualization`).
