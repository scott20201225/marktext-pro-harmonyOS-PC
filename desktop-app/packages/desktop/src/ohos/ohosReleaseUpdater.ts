import https from 'https'

export interface OhosReleaseCheckResult {
  hasUpdate: boolean
  currentVersion: string
  latestVersion: string
  releaseUrl: string
  releaseName: string
}

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)$/

const parseSemver = (raw: string): [number, number, number] | null => {
  const m = SEMVER_RE.exec(raw.trim())
  if (!m) return null
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

const compareSemver = (a: [number, number, number], b: [number, number, number]): number => {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i]
  }
  return 0
}

const fetchText = (
  url: string,
  userAgent: string,
  accept = 'application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
  redirectsLeft = 5
): Promise<{ status: number; finalUrl: string; body: string }> =>
  new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          Accept: accept,
          'User-Agent': userAgent
        },
        timeout: 10000
      },
      (res) => {
        const status = res.statusCode ?? 0
        if (status >= 300 && status < 400 && res.headers.location && redirectsLeft > 0) {
          res.resume()
          const nextUrl = new URL(res.headers.location, url).toString()
          fetchText(nextUrl, userAgent, accept, redirectsLeft - 1).then(resolve, reject)
          return
        }
        let raw = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          raw += chunk
        })
        res.on('end', () => {
          if (status < 200 || status >= 300) {
            reject(new Error(`HTTP ${status}`))
            return
          }
          resolve({ status, finalUrl: url, body: raw })
        })
      }
    )
    req.on('timeout', () => {
      req.destroy(new Error('Request timed out'))
    })
    req.on('error', reject)
  })

const fetchRedirectLocation = (url: string, userAgent: string): Promise<string | null> =>
  new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          'User-Agent': userAgent
        },
        timeout: 10000
      },
      (res) => {
        res.resume()
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          resolve(new URL(res.headers.location, url).toString())
          return
        }
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
          resolve(url)
          return
        }
        reject(new Error(`HTTP ${res.statusCode ?? 0}`))
      }
    )
    req.on('timeout', () => {
      req.destroy(new Error('Request timed out'))
    })
    req.on('error', reject)
  })

const parseAtomReleases = (xml: string): Array<{ tag: string; title: string; url: string }> => {
  const entries: Array<{ tag: string; title: string; url: string }> = []
  const entryRe = /<entry>([\s\S]*?)<\/entry>/gi
  let match: RegExpExecArray | null
  while ((match = entryRe.exec(xml)) !== null) {
    const block = match[1]
    const linkMatch = /<link[^>]+href="([^"]*\/releases\/tag\/([^"]+))"/i.exec(block)
    if (!linkMatch) continue
    const url = linkMatch[1].replace(/&amp;/g, '&')
    const tag = decodeURIComponent(linkMatch[2]).trim()
    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(block)
    const title = (titleMatch?.[1] || tag).trim()
    entries.push({ tag, title, url })
  }
  return entries
}

export async function checkHarmonyOSGitHubRelease(options: {
  appName: string
  repoSlug: string
  currentVersion: string
}): Promise<OhosReleaseCheckResult> {
  const { appName, repoSlug, currentVersion } = options
  const cleanCurrent = currentVersion.replace(/^v/i, '').trim() || '1.0.0'
  const currentTuple = parseSemver(cleanCurrent) ?? [1, 0, 0]
  const releasesUrl = `https://github.com/${repoSlug}/releases`
  const userAgent = `${appName}-HarmonyOS/${cleanCurrent}`

  let bestTuple: [number, number, number] | null = null
  let bestTag = cleanCurrent
  let bestUrl = releasesUrl
  let bestName = `v${cleanCurrent}`

  try {
    const atom = await fetchText(`https://github.com/${repoSlug}/releases.atom`, userAgent)
    const entries = parseAtomReleases(atom.body)
    for (const item of entries) {
      const parsed = parseSemver(item.tag)
      if (!parsed) continue
      if (!bestTuple || compareSemver(parsed, bestTuple) > 0) {
        bestTuple = parsed
        bestTag = item.tag.replace(/^v/i, '').trim()
        bestUrl = item.url || releasesUrl
        bestName = item.title || item.tag
      }
    }
  } catch {
    // Fallback to releases/latest redirect if Atom feed fails
    const redirected = await fetchRedirectLocation(`https://github.com/${repoSlug}/releases/latest`, userAgent)
    if (redirected) {
      const m = /\/releases\/tag\/([^/?#]+)/.exec(redirected)
      if (m) {
        const tag = decodeURIComponent(m[1]).trim()
        const parsed = parseSemver(tag)
        if (parsed) {
          bestTuple = parsed
          bestTag = tag.replace(/^v/i, '').trim()
          bestUrl = redirected
          bestName = tag
        }
      }
    }
  }

  if (!bestTuple) {
    return {
      hasUpdate: false,
      currentVersion: cleanCurrent,
      latestVersion: cleanCurrent,
      releaseUrl: releasesUrl,
      releaseName: `v${cleanCurrent}`
    }
  }

  return {
    hasUpdate: compareSemver(bestTuple, currentTuple) > 0,
    currentVersion: cleanCurrent,
    latestVersion: bestTag,
    releaseUrl: bestUrl,
    releaseName: bestName
  }
}
