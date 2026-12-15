export const ok = (cond: unknown, msg?: string): void => {
  if (!cond) throw new Error(msg || 'Assertion failed')
}
export function assert(cond: unknown, msg?: string): void {
  ok(cond, msg)
}
assert.ok = ok
assert.strictEqual = (a: unknown, b: unknown, msg?: string) => ok(a === b, msg || `${String(a)} !== ${String(b)}`)
assert.equal = (a: unknown, b: unknown, msg?: string) => ok(a == b, msg || `${String(a)} != ${String(b)}`)
export default assert
