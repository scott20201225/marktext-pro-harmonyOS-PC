export const URL = globalThis.URL
export const URLSearchParams = globalThis.URLSearchParams

export interface ParsedUrl {
  href: string
  protocol: string | null
  slashes: boolean
  host: string | null
  hostname: string | null
  port: string | null
  pathname: string | null
  path: string | null
  search: string | null
  query: string | Record<string, string | string[]>
  hash: string | null
  auth: string | null
}

export const parse = (urlStr: string, parseQueryString = false): ParsedUrl => {
  try {
    const parsed = new globalThis.URL(urlStr)
    const queryObj: Record<string, string | string[]> = {}
    if (parseQueryString) {
      parsed.searchParams.forEach((v, k) => {
        if (k in queryObj) {
          const cur = queryObj[k]
          queryObj[k] = Array.isArray(cur) ? [...cur, v] : [cur, v]
        } else {
          queryObj[k] = v
        }
      })
    }
    const auth =
      parsed.username || parsed.password
        ? `${decodeURIComponent(parsed.username)}${parsed.password ? `:${decodeURIComponent(parsed.password)}` : ''}`
        : null
    return {
      href: parsed.href,
      protocol: parsed.protocol || null,
      slashes: urlStr.includes('://'),
      host: parsed.host || null,
      hostname: parsed.hostname || null,
      port: parsed.port || null,
      pathname: parsed.pathname || null,
      path: `${parsed.pathname || ''}${parsed.search || ''}` || null,
      search: parsed.search || null,
      query: parseQueryString ? queryObj : parsed.search.replace(/^\?/, ''),
      hash: parsed.hash || null,
      auth
    }
  } catch {
    return {
      href: urlStr,
      protocol: null,
      slashes: false,
      host: null,
      hostname: null,
      port: null,
      pathname: urlStr,
      path: urlStr,
      search: null,
      query: parseQueryString ? {} : '',
      hash: null,
      auth: null
    }
  }
}

export const format = (obj: string | Partial<ParsedUrl>): string => {
  if (typeof obj === 'string') return obj
  if (obj.href) return obj.href
  const proto = obj.protocol ? (obj.protocol.endsWith(':') ? obj.protocol : `${obj.protocol}:`) : 'https:'
  const host = obj.host || obj.hostname || ''
  const pathname = obj.pathname || '/'
  const search = obj.search || ''
  const hash = obj.hash || ''
  return `${proto}//${host}${pathname}${search}${hash}`
}

export const resolve = (from: string, to: string): string => {
  try {
    return new globalThis.URL(to, from).toString()
  } catch {
    return to
  }
}

export const fileURLToPath = (urlOrString: string | globalThis.URL): string => {
  const s = typeof urlOrString === 'string' ? urlOrString : urlOrString.toString()
  if (!s.startsWith('file://')) return s
  return decodeURIComponent(s.replace(/^file:\/\//, ''))
}

export const pathToFileURL = (filePath: string): globalThis.URL => {
  const clean = filePath.startsWith('/') ? filePath : `/${filePath}`
  return new globalThis.URL(`file://${encodeURI(clean)}`)
}

export default {
  URL,
  URLSearchParams,
  parse,
  format,
  resolve,
  fileURLToPath,
  pathToFileURL
}
