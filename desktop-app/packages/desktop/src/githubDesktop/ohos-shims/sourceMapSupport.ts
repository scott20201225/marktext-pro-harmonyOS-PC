export const install = () => {
  const AnyError = Error as unknown as {
    prepareStackTrace?: (err: Error, frames: unknown[]) => string
  }
  if (typeof AnyError.prepareStackTrace !== 'function') {
    AnyError.prepareStackTrace = (err, frames) =>
      `${err.name}: ${err.message}` + frames.map(f => `\n    at ${String(f)}`).join('')
  }
}
export default { install }
