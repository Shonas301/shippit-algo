/** @action */
export function mergeSort(a: number[], lo = 0, hi = a.length - 1): void {
  if (lo >= hi) return
  const mid = Math.floor((lo + hi) / 2)
  mergeSort(a, lo, mid)
  mergeSort(a, mid + 1, hi)
  merge(a, lo, mid, hi)
}

function merge(a: number[], lo: number, mid: number, hi: number): void {
  const left = a.slice(lo, mid + 1)
  const right = a.slice(mid + 1, hi + 1)
  let i = 0
  let j = 0
  let k = lo
  while (i < left.length && j < right.length) {
    if (left[i] <= right[j]) {
      a[k] = left[i]
      i++ // @fold
    } else {
      a[k] = right[j]
      j++ // @fold
    }
    k++ // @fold
  }
  while (i < left.length) {
    a[k] = left[i]
    i++ // @fold
    k++ // @fold
  }
  while (j < right.length) {
    a[k] = right[j]
    j++ // @fold
    k++ // @fold
  }
}
