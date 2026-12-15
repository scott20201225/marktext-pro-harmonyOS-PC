export const setImmediate = (fn: (...args: unknown[]) => void, ...args: unknown[]) => setTimeout(fn, 0, ...args)
export const clearImmediate = (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
export const setTimeout = globalThis.setTimeout.bind(globalThis)
export const clearTimeout = globalThis.clearTimeout.bind(globalThis)
export const setInterval = globalThis.setInterval.bind(globalThis)
export const clearInterval = globalThis.clearInterval.bind(globalThis)
export default { setImmediate, clearImmediate, setTimeout, clearTimeout, setInterval, clearInterval }
