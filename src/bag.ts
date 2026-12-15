// a bag's keys are data: a vertex can be called "constructor", a map key "__proto__". a bag is an ordinary object
// after a structuredClone, so a key counts only as its own, and is defined rather than assigned

export const own = <T>(bag: Record<string, T>, k: string): T | undefined => (Object.hasOwn(bag, k) ? bag[k] : undefined);

export function setOwn<T>(bag: Record<string, T>, k: string, value: NoInfer<T>): void {
  Object.defineProperty(bag, k, { value, writable: true, enumerable: true, configurable: true });
}
