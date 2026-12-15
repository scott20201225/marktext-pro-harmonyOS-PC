import pathBrowserify from 'path-browserify-real'

export const resolve = pathBrowserify.resolve
export const normalize = pathBrowserify.normalize
export const isAbsolute = pathBrowserify.isAbsolute
export const join = pathBrowserify.join
export const relative = pathBrowserify.relative
export const dirname = pathBrowserify.dirname
export const basename = pathBrowserify.basename
export const extname = pathBrowserify.extname
export const format = pathBrowserify.format
export const parse = pathBrowserify.parse
export const sep = pathBrowserify.sep
export const delimiter = pathBrowserify.delimiter

const pathWithModes = {
  resolve,
  normalize,
  isAbsolute,
  join,
  relative,
  dirname,
  basename,
  extname,
  format,
  parse,
  sep,
  delimiter,
  posix: null as unknown,
  win32: null as unknown
}
pathWithModes.posix = pathWithModes
pathWithModes.win32 = pathWithModes

export const posix = pathWithModes
export const win32 = pathWithModes

export default pathWithModes
