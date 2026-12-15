export type Arc = { id: string; to: string; w: number }
export type Graph = { out(u: string): Iterable<Arc> }
export type Entry = { v: string; d: number }
export type Paths = { dist: Map<string, number>; prev: Map<string, string> }

function siftUp(h: Entry[], i: number): void {
  // @role rising = h[i]
  while (i > 0) {
    const p = (i - 1) >> 1
    // @step "{h[i].v} at {h[i].d}: is its parent {h[p].v} at {h[p].d} no further?"
    if (h[p].d <= h[i].d) break
    // @step "{h[i].v} moves up past {h[p].v}"
    [h[i], h[p]] = [h[p], h[i]]
    i = p // @fold
  }
}

function siftDown(h: Entry[], i: number): void {
  // @role sinking = h[i]
  // @region children = h[l..l + 1]
  let l = 2 * i + 1
  while (l < h.length) {
    let m = l
    // @step "which child of {h[i].v} is nearer?"
    if (l + 1 < h.length && h[l + 1].d < h[l].d) m = l + 1
    // @step "{h[i].v} at {h[i].d}: is its nearer child {h[m].v} at {h[m].d} no nearer?"
    if (h[i].d <= h[m].d) break
    // @step "{h[i].v} moves down past {h[m].v}"
    [h[i], h[m]] = [h[m], h[i]]
    i = m // @fold
    l = 2 * i + 1 // @fold
  }
}

/** @action */
export function push(h: Entry[], e: Entry): void {
  // @step "queue {e.v} at {e.d}"
  h.push(e)
  siftUp(h, h.length - 1)
}

/** @action */
export function pop(h: Entry[]): Entry {
  // @role min = h[0]
  const top = h[0]
  // @step "take {top.v} at {top.d}, the nearest in the queue. the last entry fills its place"
  h[0] = h[h.length - 1]
  h.pop() // @fold
  siftDown(h, 0)
  return top
}

function expand(g: Graph, u: string, dist: Map<string, number>, prev: Map<string, string>, pq: Entry[]): void {
  // @role current = g[u]
  // @step "another edge out of {u}? {e.id}, length {e.w}"
  for (const e of g.out(u)) {
    const d = dist.get(u)! + e.w
    // @step "{u} to {e.to} makes {d}. shorter than what {e.to} has?"
    if (!dist.has(e.to) || d < dist.get(e.to)!) {
      // @step "{e.to} is now {d} away, by way of {u}"
      dist.set(e.to, d)
      prev.set(e.to, u) // @fold
      push(pq, { v: e.to, d })
    }
  }
}

/** @action */
export function dijkstra(g: Graph, source: string, target?: string): Paths {
  // @step "nothing known yet: no distances, no tree, nothing settled, an empty queue"
  const dist = new Map<string, number>()
  const prev = new Map<string, string>() // @fold
  const settled = new Set<string>() // @fold
  const pq: Entry[] = [] // @fold
  // @step "start at {source}, 0 away"
  dist.set(source, 0)
  push(pq, { v: source, d: 0 })
  while (pq.length > 0) {
    const top = pop(pq)
    // @step "{top.v} at {top.d}: settled already? then this entry is stale"
    if (settled.has(top.v)) continue
    // @step "settle {top.v} at {top.d}: nothing left in the queue is nearer"
    settled.add(top.v)
    if (top.v === target) break
    expand(g, top.v, dist, prev, pq)
  }
  return { dist, prev }
}
