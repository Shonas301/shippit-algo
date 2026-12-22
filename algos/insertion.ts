/** @action */
export function insertionSort(a: number[]): void {
  for (let i = 1; i < a.length; i++) {
    // @step "lift {a[i]} out of slot {i}. everything left of it is in order"
    const key = a[i]
    let j = i - 1
    // @step "is there an item left of slot {j + 1}, and is it bigger than {key}?"
    while (j >= 0 && a[j] > key) {
      // @step "shift {a[j]} right"
      a[j + 1] = a[j]
      j-- // @fold
    }
    // @step "put {key} down in slot {j + 1}"
    a[j + 1] = key
  }
}
