/** @action */
export function reverse(a: number[]): void {
  for (let i = 0, j = a.length - 1; i < j; i++, j--) {
    const t = a[i]
    a[i] = a[j] // @fold
    a[j] = t // @fold
  }
}
