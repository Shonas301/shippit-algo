/** @action */
export function quicksort(a: number[], lo = 0, hi = a.length - 1): void {
  // @region active = a[lo..hi]
  // @step "{hi - lo + 1} in this range: fewer than two? then it is sorted"
  if (lo >= hi) return
  const p = partition(a, lo, hi)
  // @step "slot {p} is final. sort what is left of it"
  quicksort(a, lo, p - 1)
  // @step "now sort what is right of slot {p}"
  quicksort(a, p + 1, hi)
}

function partition(a: number[], lo: number, hi: number): number {
  // @role pivot = a[hi]
  // @region smaller = a[lo..i)
  // @step "take the last item, {a[hi]}, as the pivot"
  const pivot = a[hi]
  let i = lo
  for (let j = lo; j < hi; j++) {
    // @step "{a[j]} < pivot {pivot}?"
    if (a[j] < pivot) {
      // @step "swap {a[j]} into slot {i}"
      [a[i], a[j]] = [a[j], a[i]]
      i++ // @fold
    }
  }
  // @step "pivot to its final slot {i}"
  [a[i], a[hi]] = [a[hi], a[i]]
  return i
}
