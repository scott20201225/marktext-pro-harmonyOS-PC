export const format = (f: unknown, ...args: unknown[]): string => {
  if (typeof f !== 'string') return [f, ...args].map(String).join(' ')
  let i = 0
  return f.replace(/%[sdj%]/g, m => {
    if (m === '%%') return '%'
    if (i >= args.length) return m
    const val = args[i++]
    return m === '%j' ? JSON.stringify(val) : String(val)
  })
}

export const inherits = (ctor: { prototype: object }, superCtor: { prototype: object }) => {
  if (ctor && superCtor) {
    Object.setPrototypeOf(ctor.prototype, superCtor.prototype)
  }
}

export const inspect = (v: unknown): string => {
  try {
    return typeof v === 'string' ? v : JSON.stringify(v)
  } catch {
    return String(v)
  }
}

export const promisify = Object.assign(
  <T extends (...args: unknown[]) => unknown>(fn: T) => {
    const customSymbol = Symbol.for('nodejs.util.promisify.custom')
    if (fn && typeof (fn as unknown as Record<symbol, unknown>)[customSymbol] === 'function') {
      return (fn as unknown as Record<symbol, (...args: unknown[]) => Promise<unknown>>)[customSymbol]
    }
    return (...args: unknown[]) =>
      new Promise((resolve, reject) => {
        if (typeof fn !== 'function') {
          reject(new TypeError('The "original" argument must be of type Function'))
          return
        }
        fn(...args, (err: unknown, ...values: unknown[]) => {
          if (err) reject(err)
          else resolve(values.length <= 1 ? values[0] : values)
        })
      })
  },
  { custom: Symbol.for('nodejs.util.promisify.custom') }
)

export default {
  format,
  inherits,
  inspect,
  promisify
}
