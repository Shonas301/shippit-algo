/** @action */
export function insertionSort(a: number[]): void {
  for (let i = 1; i < a.length; i++) {
    const key = a[i]
    let j = i - 1
    while (j >= 0 && a[j] > key) {
      // @step "shift {a[j]} right"
      a[j + 1] = a[j]
      j-- // @fold
    }
    a[j + 1] = key
  }
}
