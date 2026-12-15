export const parse = (str: string): Record<string, string | string[]> => {
  const out: Record<string, string | string[]> = {}
  const params = new URLSearchParams(str.startsWith('?') ? str.slice(1) : str)
  params.forEach((v, k) => {
    if (k in out) {
      const cur = out[k]
      out[k] = Array.isArray(cur) ? [...cur, v] : [cur, v]
    } else {
      out[k] = v
    }
  })
  return out
}

export const stringify = (obj: Record<string, unknown>): string => {
  const params = new URLSearchParams()
  for (const [k, v] of Object.entries(obj || {})) {
    if (v === undefined || v === null) continue
    if (Array.isArray(v)) {
      for (const item of v) params.append(k, String(item))
    } else {
      params.append(k, String(v))
    }
  }
  return params.toString()
}

export const escape = encodeURIComponent
export const unescape = decodeURIComponent

export default { parse, stringify, escape, unescape }
