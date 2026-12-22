# shippit-algo

algorithm visualizer for shippit.live. spikes 1 to 3: the build transform, the tracer, and a first demo page.

one typescript source produces a trace (an initial snapshot plus steps of reversible ops). `pnpm demo` serves the demo on :8788 (quicksort, insertion sort, merge sort, avl insert, dijkstra): structure on the left, the code that ran on the right, step either way.

the code shows twice: the plain algorithm, and the same file with the comments that draw it. at each step the `@step` that wrote the caption is lit, and a `@role` or `@region` is underlined while the current frame has it on the stage (`demo/annotated.ts`).

a run has a link: "copy link" gives the algorithm, its input, the step and the stepping mode as a query string (`?algo=mergesort&values=5,2,8&step=12`, `demo/link.ts`). the run is made again from its input, so an edit to an algorithm can move where an old link's step lands. a tree's link carries its inserts in order, 200 at most.

from 1200px wide the page is the window's height and the stage scales to fit. below that it scrolls as before.

- `pnpm test` runs the unit tests (store, directives, transform, tracer), the worked-example claims for quicksort, avl and item identity, and the conformance tests over 23 cases: 8 quicksort inputs, 4 insertion sort, 5 merge sort, 4 avl rotations, a 30-key avl session and a folded three-statement swap
  - seven conformance tests per case; 7a (item ids at the end match the untransformed source run on boxed values) runs with directives on and off on the 18 seq cases. 197 of 197 pass
  - test 6, 7a and 7b compare item ids, not just values. tests 1 and 3 compare values against the real structure
- `pnpm lint`, `pnpm typecheck`, `pnpm demo:build`
- `pnpm worker` builds with a local chrome origin into `dist/local` and serves it under `wrangler dev`. `pnpm run deploy` (not `pnpm deploy`, that's pnpm's own command) builds with `https://shippit.live` into `dist/demo`, then `scripts/check-deploy.mjs` refuses it unless every page carries an https chrome and `_headers` is there
- security headers come from `_headers`, written at build time (`src/headers.ts`): csp with `script-src 'self'` + chrome.js, no `unsafe-eval` (compiled algos ship as real functions, nothing is eval'd), `frame-ancestors 'none'`, hsts, nosniff

spike 3: `// @inline` above a pure read helper gives it no span (avl's `height`). an item whose only home is a local is shown in that local's frame (insertion sort's `key`), and conformance 7c checks no item ever vanishes. the counts above are from spike 2; `pnpm test` prints the current ones.

a role (`// @role pivot = a[hi]`) names the item that was in the slot when the slot expression last changed value, stored as `{ $item: id }`. while the expression holds still the role stays with that item: across a swap, into another seq, or held in a local. an index out of range leaves the role absent. once the item is in no seq and no local (popped, overwritten), the role takes whatever the slot holds now.

a held item carries `from`, the seq slot it was lifted out of, and hovers over that slot. a put-down `move` carries `lifted` so its undo can hold the item again; the item that lands back in a slot drops `from`. a slice's seq, and the `new` op that makes it, carry `from` too: the source seq and the start index.

the three sorts are captioned: every test that decides something and every write to the array. merge sort also brackets the range it is on and the part merged so far.

avl insert is captioned: each compare and descend, the empty spot, height updates, the balance checks, and each pointer change of a rotation. on an `if (c) stmt` one-liner a caption goes to the test, so the step that places the new node and a caller's relink after a call return stay uncaptioned.

dijkstra runs on an 8-vertex teaching graph (`algos/dijkstra.ts`, `demo/graphs.ts`). what it added:

- two store shapes. `keyed` is a map or a set (a member maps to `true`); removing a key is a `set` op with no `v`, so there are still nine ops. `graph` is data the scene hands the session before an action (`session.graph(name, data)`); the algorithm only reads it through `g.out(u)`, and each arc pulled is a read of that edge
- a plain object is a value, `{ $rec: fields }`, so a queue entry `{ v, d }` is a seq item with its own id
- `for (const x of xs)` is instrumented: one test step per pull, true with the element and false at the end. the iterable runs inside the first of them, so a call in it belongs to the loop's line
- an empty `[]`, a `new Map` or a `new Set` bound at its declaration is tracked under the local's name and kept for the rest of the session. a second run in one session makes `dist#2`, so the demo starts a session per run
- `push` is an `ins` with an id that is never reused; `pop` is a `del`. the textbook heap pop (`top = h[0]; h[0] = h[last]; h.pop()`) lifts the nearest entry into `top`, moves the last entry up and drops the slot it left
- settled, frontier and tentative distance are a lens in the scene (`demo/graph-scene.ts`), not directives. frontier: has a distance, not settled
- 11 more cases, 34 in all: 8 dijkstra runs and 3 heap sessions. 316 conformance tests. `test/golden.json` holds a hash of the build and traces of every case, so a change to an existing trace fails

limits it leaves: a write past the end of a seq by index, `shift`, `unshift` and `splice` still throw; `const x = h.pop()` carries no identity; a Map or Set method the tracer doesn't follow throws; a role can't name a block-scoped local, which is why the per-vertex loop is its own function.

a local called `nodes` or `frame<n>` gets a suffix (`nodes#2`), since the tracer keeps those ids; a seq or a graph handed in under one throws. a record that leads back to itself is cut there: the way back reads `{ $opaque: "object" }`. a record changed in place inside a tracked seq is still not traced: after `h[0].d = 3` the mirror keeps the old `d`.

how identity works (spike 2): the transform marks pure transfers (an element read, a local, a ternary or destructuring pair of those). a seq write that carries an item moves it there, and the slot it left keeps an echo of its value. a computed write keeps the slot's item. `slice` moves the items into a new seq owned by the slicing frame.

limits: values passed through a return or a call argument carry no identity; a destructuring with a local target is not marked; a call inside a destructuring source can drop its tokens; a slice that outlives its frame throws.

the contract and the thinking behind it live one level up, in `../.thinking/` (stream `algo-visualization`; local, not committed).
