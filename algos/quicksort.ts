/** @action */
export function quicksort(a: number[], lo = 0, hi = a.length - 1): void {
  // @region active = a[lo..hi]
  if (lo >= hi) return
  const p = partition(a, lo, hi)
  quicksort(a, lo, p - 1)
  quicksort(a, p + 1, hi)
}

function partition(a: number[], lo: number, hi: number): number {
  // @role pivot = a[hi]
  // @region smaller = a[lo..i)
  const pivot = a[hi]
  let i = lo
  for (let j = lo; j < hi; j++) {
    // @step "{a[j]} < pivot {pivot}?"
    if (a[j] < pivot) {
      [a[i], a[j]] = [a[j], a[i]]
      i++ // @fold
    }
  }
  // @step "pivot to its final slot {i}"
  [a[i], a[hi]] = [a[hi], a[i]]
  return i
}
