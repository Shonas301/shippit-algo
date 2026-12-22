/** @action */
export function mergeSort(a: number[], lo = 0, hi = a.length - 1): void {
  // @region active = a[lo..hi]
  // @step "{hi - lo + 1} in this range: fewer than two? then it is sorted"
  if (lo >= hi) return
  const mid = Math.floor((lo + hi) / 2)
  // @step "sort the left half, slots {lo} to {mid}"
  mergeSort(a, lo, mid)
  // @step "sort the right half, slots {mid + 1} to {hi}"
  mergeSort(a, mid + 1, hi)
  // @step "both halves are sorted: merge them into slots {lo} to {hi}"
  merge(a, lo, mid, hi)
}

function merge(a: number[], lo: number, mid: number, hi: number): void {
  // @region merged = a[lo..k)
  // @step "copy out the left half, slots {lo} to {mid}"
  const left = a.slice(lo, mid + 1)
  // @step "copy out the right half, slots {mid + 1} to {hi}"
  const right = a.slice(mid + 1, hi + 1)
  let i = 0
  let j = 0
  let k = lo
  while (i < left.length && j < right.length) {
    // @step "{left[i]} <= {right[j]}? a tie takes the left, so equal items keep their order"
    if (left[i] <= right[j]) {
      // @step "{left[i]} from the left goes to slot {k}"
      a[k] = left[i]
      i++ // @fold
    } else {
      // @step "{right[j]} from the right goes to slot {k}"
      a[k] = right[j]
      j++ // @fold
    }
    k++ // @fold
  }
  while (i < left.length) {
    // @step "the right is used up: {left[i]} goes to slot {k}"
    a[k] = left[i]
    i++ // @fold
    k++ // @fold
  }
  while (j < right.length) {
    // @step "the left is used up: {right[j]} goes to slot {k}"
    a[k] = right[j]
    j++ // @fold
    k++ // @fold
  }
}
