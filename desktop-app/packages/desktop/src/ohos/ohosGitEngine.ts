import { ipcMain, net, BrowserWindow } from 'electron'
import * as fs from 'fs'
import * as fsPromises from 'fs/promises'
import * as os from 'os'
import * as path from 'path'
import git, { Errors, HttpClient, GitHttpRequest, GitHttpResponse } from 'isomorphic-git'
import { createTwoFilesPatch, diffLines } from 'diff'
import { listOhosCredentials, safeRenameAsync, safeRenameSync } from './ohosNodeBridge'

export const NULL_TREE_SHA = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

export interface OhosGitExecOptions {
  env?: Record<string, string | undefined>
  stdin?: string | { __ohosBufferBase64: string }
  encoding?: 'utf8' | 'buffer'
  operationId?: string
  urlHint?: string
}

export interface OhosGitExecResult {
  stdout: string | { __ohosBufferBase64: string }
  stderr: string
  exitCode: number
}

let gitEngineRegistered = false

const encodeResultStdout = (
  data: string | Buffer,
  encoding?: 'utf8' | 'buffer'
): string | { __ohosBufferBase64: string } => {
  if (encoding === 'buffer') {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8')
    return { __ohosBufferBase64: buf.toString('base64') }
  }
  return Buffer.isBuffer(data) ? data.toString('utf8') : data
}

const decodeStdin = (stdin?: OhosGitExecOptions['stdin']): string => {
  if (!stdin) return ''
  if (typeof stdin === 'string') return stdin
  if (typeof stdin === 'object' && typeof stdin.__ohosBufferBase64 === 'string') {
    return Buffer.from(stdin.__ohosBufferBase64, 'base64').toString('utf8')
  }
  return ''
}

const createOhosGitFs = () => {
  const wrapPromises = {
    readFile: fsPromises.readFile,
    writeFile: async (filePath: fs.PathLike, data: string | Uint8Array, options?: unknown) => {
      await fsPromises.mkdir(path.dirname(String(filePath)), { recursive: true }).catch(() => undefined)
      return fsPromises.writeFile(filePath, data as never, options as never)
    },
    unlink: fsPromises.unlink,
    readdir: fsPromises.readdir,
    mkdir: fsPromises.mkdir,
    rmdir: fsPromises.rmdir,
    stat: fsPromises.stat,
    lstat: fsPromises.lstat,
    readlink: fsPromises.readlink,
    symlink: fsPromises.symlink,
    chmod: fsPromises.chmod,
    rename: async (oldPath: fs.PathLike, newPath: fs.PathLike) => {
      await safeRenameAsync(String(oldPath), String(newPath))
    },
    rm: fsPromises.rm
  }

  return {
    promises: wrapPromises,
    readFile: fs.readFile,
    writeFile: fs.writeFile,
    unlink: fs.unlink,
    readdir: fs.readdir,
    mkdir: fs.mkdir,
    rmdir: fs.rmdir,
    stat: fs.stat,
    lstat: fs.lstat,
    readlink: fs.readlink,
    symlink: fs.symlink,
    chmod: fs.chmod,
    rename: (oldPath: fs.PathLike, newPath: fs.PathLike, cb: (err?: NodeJS.ErrnoException | null) => void) => {
      try {
        safeRenameSync(String(oldPath), String(newPath))
        cb(null)
      } catch (err) {
        cb(err as NodeJS.ErrnoException)
      }
    }
  }
}

const ohosFs = createOhosGitFs()

const collectAsyncIterable = async (
  body: GitHttpRequest['body']
): Promise<Uint8Array | undefined> => {
  if (!body) return undefined
  const chunks: Uint8Array[] = []
  let total = 0
  for await (const chunk of body) {
    chunks.push(chunk)
    total += chunk.byteLength
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return merged
}

const createOhosHttpClient = (): HttpClient => ({
  async request(req: GitHttpRequest): Promise<GitHttpResponse> {
    const fetcher = typeof net?.fetch === 'function' ? net.fetch.bind(net) : globalThis.fetch
    const bodyBytes = await collectAsyncIterable(req.body)
    const response = await fetcher(req.url, {
      method: req.method || 'GET',
      headers: req.headers || {},
      body: bodyBytes ? Buffer.from(bodyBytes) : undefined,
      signal: req.signal
    })
    const headers: Record<string, string> = {}
    response.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value
    })
    const arrayBuf = await response.arrayBuffer()
    const payload = new Uint8Array(arrayBuf)
    let consumed = false
    const asyncBody: AsyncIterableIterator<Uint8Array> = {
      async next() {
        if (consumed || payload.byteLength === 0) {
          consumed = true
          return { done: true, value: undefined as unknown as Uint8Array }
        }
        consumed = true
        return { done: false, value: payload }
      },
      [Symbol.asyncIterator]() {
        return this
      }
    }
    return {
      url: response.url || req.url,
      method: req.method || 'GET',
      headers,
      body: asyncBody,
      statusCode: response.status,
      statusMessage: response.statusText
    }
  }
})

const ohosHttp = createOhosHttpClient()

const emitProgress = (
  operationId: string | undefined,
  phase: string,
  loaded: number,
  total: number
): void => {
  if (!operationId) return
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('mt::ohos-git::progress', { operationId, phase, loaded, total })
    }
  }
}

const resolveGitHubAuth = (
  targetUrl?: string,
  env?: Record<string, string | undefined>
): { username: string; password: string } | undefined => {
  if (targetUrl) {
    try {
      const parsed = new URL(targetUrl)
      if (parsed.username || parsed.password) {
        return {
          username: decodeURIComponent(parsed.username || 'x-access-token'),
          password: decodeURIComponent(parsed.password || '')
        }
      }
    } catch {
      // ignore invalid url
    }
  }

  const tokenFromEnv =
    env?.GITHUB_TOKEN ||
    env?.GH_TOKEN ||
    env?.MARKTEXTPRO_GITHUB_TOKEN
  if (tokenFromEnv) {
    return { username: 'x-access-token', password: tokenFromEnv }
  }

  const credentials = listOhosCredentials()
  if (!credentials.length) return undefined

  let targetHost = 'github.com'
  if (targetUrl) {
    try {
      targetHost = new URL(targetUrl).hostname.toLowerCase()
    } catch {
      // ignore
    }
  }

  // Prefer credential matching host (`GitHub Desktop - https://api.github.com`, etc.)
  const match =
    credentials.find(c => {
      const svcLower = c.service.toLowerCase()
      if (targetHost === 'github.com') {
        return svcLower.includes('api.github.com') || svcLower.includes('github.com')
      }
      return svcLower.includes(targetHost)
    }) || credentials[0]

  if (!match?.password) return undefined
  return {
    username: match.account || 'x-access-token',
    password: match.password
  }
}

const buildAuthCallbacks = (operationId?: string, env?: Record<string, string | undefined>) => ({
  onAuth: (url: string) => {
    const creds = resolveGitHubAuth(url, env)
    if (creds) {
      return { username: creds.username, password: creds.password }
    }
    return { cancel: true }
  },
  onAuthFailure: (_url: string) => ({ cancel: true }),
  onProgress: (ev: { phase: string; loaded: number; total: number }) => {
    emitProgress(operationId, ev.phase, ev.loaded, ev.total)
  }
})

// ----------------- Global & local INI config helper -----------------

interface IniEntry {
  section: string
  subsection?: string
  key: string
  value: string
}

const getGlobalConfigPath = (env?: Record<string, string | undefined>): string => {
  const home = env?.HOME || os.homedir()
  return path.join(home, '.gitconfig')
}

const parseConfigKeyPath = (fullKey: string): { section: string; subsection?: string; key: string } => {
  const firstDot = fullKey.indexOf('.')
  const lastDot = fullKey.lastIndexOf('.')
  if (firstDot === -1) {
    return { section: fullKey.toLowerCase(), key: '' }
  }
  if (firstDot === lastDot) {
    return {
      section: fullKey.slice(0, firstDot).toLowerCase(),
      key: fullKey.slice(lastDot + 1)
    }
  }
  return {
    section: fullKey.slice(0, firstDot).toLowerCase(),
    subsection: fullKey.slice(firstDot + 1, lastDot),
    key: fullKey.slice(lastDot + 1)
  }
}

const formatFullConfigKey = (entry: IniEntry): string => {
  return entry.subsection
    ? `${entry.section}.${entry.subsection}.${entry.key}`
    : `${entry.section}.${entry.key}`
}

const readIniFile = async (filePath: string): Promise<IniEntry[]> => {
  try {
    const content = await fsPromises.readFile(filePath, 'utf8')
    const entries: IniEntry[] = []
    let currentSection = ''
    let currentSubsection: string | undefined
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line || line.startsWith('#') || line.startsWith(';')) continue
      const secMatch = /^\[([a-zA-Z0-9-]+)(?:\s+"((?:\\.|[^"])*)")?\]$/.exec(line)
      if (secMatch) {
        currentSection = secMatch[1].toLowerCase()
        currentSubsection = secMatch[2]?.replace(/\\"/g, '"')
        continue
      }
      const kvMatch = /^([a-zA-Z0-9-]+)\s*=\s*(.*)$/.exec(line)
      if (kvMatch && currentSection) {
        let value = kvMatch[2].trim()
        if (value.startsWith('"') && value.endsWith('"')) {
          value = value.slice(1, -1).replace(/\\"/g, '"')
        }
        entries.push({
          section: currentSection,
          subsection: currentSubsection,
          key: kvMatch[1],
          value
        })
      }
    }
    return entries
  } catch {
    return []
  }
}

const writeIniFile = async (filePath: string, entries: IniEntry[]): Promise<void> => {
  await fsPromises.mkdir(path.dirname(filePath), { recursive: true })
  const grouped = new Map<string, IniEntry[]>()
  for (const entry of entries) {
    const header = entry.subsection
      ? `[${entry.section} "${entry.subsection.replace(/"/g, '\\"')}"]`
      : `[${entry.section}]`
    const list = grouped.get(header) || []
    list.push(entry)
    grouped.set(header, list)
  }
  const lines: string[] = []
  for (const [header, groupEntries] of grouped.entries()) {
    lines.push(header)
    for (const entry of groupEntries) {
      lines.push(`\t${entry.key} = ${entry.value}`)
    }
  }
  await fsPromises.writeFile(filePath, lines.join('\n') + (lines.length ? '\n' : ''), 'utf8')
}

const normalizeBoolString = (val: string): string => {
  const lower = val.trim().toLowerCase()
  if (lower === '1' || lower === 'yes' || lower === 'on' || lower === 'true' || lower === '') {
    return 'true'
  }
  if (lower === '0' || lower === 'no' || lower === 'off' || lower === 'false') {
    return 'false'
  }
  return val
}

const resolveRepoRoot = async (cwd: string): Promise<string | null> => {
  try {
    return await git.findRoot({ fs: ohosFs, filepath: path.resolve(cwd) })
  } catch {
    return null
  }
}

const readLocalConfigEntries = async (dir: string): Promise<IniEntry[]> => {
  return readIniFile(path.join(dir, '.git', 'config'))
}

const getConfigSingleValue = async (
  dir: string | null,
  fullKey: string,
  onlyLocal: boolean,
  env?: Record<string, string | undefined>
): Promise<string | null> => {
  const target = parseConfigKeyPath(fullKey)
  const matches = (e: IniEntry) =>
    e.section === target.section &&
    (e.subsection ?? '') === (target.subsection ?? '') &&
    e.key.toLowerCase() === target.key.toLowerCase()

  if (dir) {
    const localEntries = await readLocalConfigEntries(dir)
    for (let i = localEntries.length - 1; i >= 0; i--) {
      if (matches(localEntries[i])) return localEntries[i].value
    }
    if (onlyLocal) return null
  }

  const globalEntries = await readIniFile(getGlobalConfigPath(env))
  for (let i = globalEntries.length - 1; i >= 0; i--) {
    if (matches(globalEntries[i])) return globalEntries[i].value
  }
  return null
}

// ----------------- Core helpers -----------------

const isBinaryBuffer = (buf: Uint8Array): boolean => {
  const checkLen = Math.min(buf.length, 8192)
  for (let i = 0; i < checkLen; i++) {
    if (buf[i] === 0) return true
  }
  return false
}

const formatRawDate = (timestampSeconds: number, timezoneOffsetMinutes = 0): string => {
  const sign = timezoneOffsetMinutes <= 0 ? '+' : '-'
  const abs = Math.abs(timezoneOffsetMinutes)
  const hh = String(Math.floor(abs / 60)).padStart(2, '0')
  const mm = String(abs % 60).padStart(2, '0')
  return `${timestampSeconds} ${sign}${hh}${mm}`
}

const resolveRefSafe = async (dir: string, ref: string): Promise<string | null> => {
  if (!ref || ref === NULL_TREE_SHA) return ref || null
  if (/^[0-9a-f]{40}$/i.test(ref)) return ref
  try {
    if (ref.endsWith('^')) {
      const baseRef = ref.slice(0, -1)
      const baseOid = await resolveRefSafe(dir, baseRef)
      if (!baseOid) return null
      const commitObj = await git.readCommit({ fs: ohosFs, dir, oid: baseOid })
      if (!commitObj.commit.parent.length) return null
      return commitObj.commit.parent[0]
    }
    return await git.resolveRef({ fs: ohosFs, dir, ref })
  } catch {
    try {
      return await git.expandOid({ fs: ohosFs, dir, oid: ref })
    } catch {
      return null
    }
  }
}

const readBlobAtCommit = async (
  dir: string,
  commitRef: string,
  filepath: string
): Promise<Buffer | null> => {
  if (!commitRef || commitRef === NULL_TREE_SHA) return null
  const oid = await resolveRefSafe(dir, commitRef)
  if (!oid) return null
  try {
    const res = await git.readBlob({
      fs: ohosFs,
      dir,
      oid,
      filepath: filepath.replace(/\\/g, '/')
    })
    return Buffer.from(res.blob)
  } catch {
    return null
  }
}

const countAheadBehind = async (
  dir: string,
  leftRef: string,
  rightRef: string
): Promise<{ ahead: number; behind: number } | null> => {
  const leftOid = await resolveRefSafe(dir, leftRef)
  const rightOid = await resolveRefSafe(dir, rightRef)
  if (!leftOid || !rightOid) return null
  if (leftOid === rightOid) return { ahead: 0, behind: 0 }

  const [leftLog, rightLog] = await Promise.all([
    git.log({ fs: ohosFs, dir, ref: leftOid, depth: 1000 }),
    git.log({ fs: ohosFs, dir, ref: rightOid, depth: 1000 })
  ])
  const leftSet = new Set(leftLog.map(c => c.oid))
  const rightSet = new Set(rightLog.map(c => c.oid))

  let ahead = 0
  for (const oid of leftSet) {
    if (!rightSet.has(oid)) ahead++
  }
  let behind = 0
  for (const oid of rightSet) {
    if (!leftSet.has(oid)) behind++
  }
  return { ahead, behind }
}

const collectBlobMapForTree = async (
  dir: string,
  ref: string | null
): Promise<Map<string, string>> => {
  const map = new Map<string, string>()
  if (!ref || ref === NULL_TREE_SHA) return map
  const oid = await resolveRefSafe(dir, ref)
  if (!oid) return map
  await git.walk({
    fs: ohosFs,
    dir,
    trees: [git.TREE({ ref: oid })],
    map: async (filepath, [entry]) => {
      if (!entry || filepath === '.') return
      const type = await entry.type()
      if (type === 'blob') {
        const blobOid = await entry.oid()
        map.set(filepath, blobOid)
      }
    }
  })
  return map
}

const parseFormatEscapes = (fmt: string): string => {
  const clean = fmt.startsWith('format:')
    ? fmt.slice('format:'.length)
    : fmt.startsWith('tformat:')
      ? fmt.slice('tformat:'.length)
      : fmt
  return clean
    .replace(/%x00/g, '\0')
    .replace(/%00/g, '\0')
    .replace(/%x0a/gi, '\n')
    .replace(/%n/g, '\n')
}

const mapGitError = (err: unknown): { exitCode: number; stderr: string } => {
  if (err && typeof err === 'object') {
    const code = (err as { code?: string }).code
    const message = (err as { message?: string }).message || String(err)
    const lower = message.toLowerCase()

    if (
      code === Errors.HttpError.code &&
      (lower.includes('401') || lower.includes('403') || lower.includes('authentication'))
    ) {
      return {
        exitCode: 128,
        stderr: `fatal: Authentication failed for remote repository (${message})\n`
      }
    }
    if (lower.includes('404') || lower.includes('not found')) {
      return {
        exitCode: 128,
        stderr: `fatal: repository not found: ${message}\n`
      }
    }
    if (code === Errors.PushRejectedError.code || lower.includes('non-fast-forward')) {
      return {
        exitCode: 1,
        stderr: `! [rejected] non-fast-forward updates were rejected because the remote contains work that you do not have locally.\n`
      }
    }
    if (code === Errors.MergeNotSupportedError.code || code === Errors.MergeConflictError.code) {
      return {
        exitCode: 1,
        stderr: `CONFLICT (content): Merge conflict (${message})\n`
      }
    }
    if (code === Errors.NotFoundError.code) {
      return {
        exitCode: 128,
        stderr: `fatal: ambiguous argument or not found: ${message}\n`
      }
    }
    return { exitCode: 128, stderr: `fatal: ${message}\n` }
  }
  return { exitCode: 128, stderr: `fatal: ${String(err)}\n` }
}

// ----------------- Command Handlers -----------------

const handleRevParse = async (args: string[], cwd: string): Promise<OhosGitExecResult> => {
  const dir = await resolveRepoRoot(cwd)
  if (!dir) {
    return {
      stdout: '',
      stderr: `fatal: not a git repository (or any of the parent directories): .git\n`,
      exitCode: 128
    }
  }

  if (
    args.includes('--is-bare-repository') &&
    args.includes('--show-cdup') &&
    args.includes('--git-dir')
  ) {
    const relCdup = path.relative(path.resolve(cwd), path.resolve(dir))
    const cdup = relCdup ? `${relCdup.replace(/\\/g, '/')}/` : ''
    const gitDirRel = path.relative(path.resolve(cwd), path.join(dir, '.git')) || '.git'
    return {
      stdout: `false\n${cdup}\n${gitDirRel}\n`,
      stderr: '',
      exitCode: 0
    }
  }

  if (args.includes('--show-toplevel')) {
    return { stdout: `${dir}\n`, stderr: '', exitCode: 0 }
  }

  if (args.includes('--git-dir') || args.includes('--git-common-dir')) {
    return { stdout: `${path.join(dir, '.git')}\n`, stderr: '', exitCode: 0 }
  }

  const upstreamArg = args.find(a => a.includes('@{upstream}') || a.includes('@{u}'))
  if (upstreamArg) {
    let branchName = upstreamArg.replace(/@\{u(pstream)?\}$/, '')
    if (!branchName) {
      branchName = (await git.currentBranch({ fs: ohosFs, dir, fullname: false })) || ''
    }
    branchName = branchName.replace(/^refs\/heads\//, '')
    if (!branchName) {
      return { stdout: '', stderr: 'fatal: HEAD does not point to a branch\n', exitCode: 128 }
    }
    const remote = await getConfigSingleValue(dir, `branch.${branchName}.remote`, true)
    const mergeRef = await getConfigSingleValue(dir, `branch.${branchName}.merge`, true)
    if (!remote || !mergeRef) {
      return {
        stdout: '',
        stderr: `fatal: no upstream configured for branch '${branchName}'\n`,
        exitCode: 128
      }
    }
    const remoteBranch = mergeRef.replace(/^refs\/heads\//, '')
    const full = `refs/remotes/${remote}/${remoteBranch}`
    if (args.includes('--symbolic-full-name')) {
      return { stdout: `${full}\n`, stderr: '', exitCode: 0 }
    }
    const oid = await resolveRefSafe(dir, full)
    if (!oid) {
      return { stdout: '', stderr: `fatal: unknown revision ${full}\n`, exitCode: 128 }
    }
    return { stdout: `${oid}\n`, stderr: '', exitCode: 0 }
  }

  const abbrevIdx = args.indexOf('--abbrev-ref')
  if (abbrevIdx !== -1) {
    const target = args[abbrevIdx + 1] || 'HEAD'
    if (target === 'HEAD') {
      const branch = await git.currentBranch({ fs: ohosFs, dir, fullname: false })
      return { stdout: `${branch || 'HEAD'}\n`, stderr: '', exitCode: 0 }
    }
  }

  // Fallback ref verification
  const target = args.filter(a => !a.startsWith('-') && a !== '--quiet' && a !== '--verify').pop()
  if (target) {
    const oid = await resolveRefSafe(dir, target)
    if (!oid) {
      return { stdout: '', stderr: `fatal: Needed a single revision\n`, exitCode: 128 }
    }
    return { stdout: `${oid}\n`, stderr: '', exitCode: 0 }
  }

  return { stdout: '', stderr: '', exitCode: 0 }
}

const handleConfig = async (
  args: string[],
  cwd: string,
  env?: Record<string, string | undefined>
): Promise<OhosGitExecResult> => {
  const nullSep = args.includes('-z') || args.includes('--null')
  const isGlobal = args.includes('--global')
  const isLocal = args.includes('--local')
  const isList = args.includes('-l') || args.includes('--list')
  const isUnset = args.includes('--unset') || args.includes('--unset-all')
  const isAdd = args.includes('--add')
  const isBoolType =
    args.includes('--bool') ||
    args.includes('--type=bool') ||
    (args.includes('--type') && args[args.indexOf('--type') + 1] === 'bool')

  let fileOverride: string | null = null
  const fileIdx = args.indexOf('-f') !== -1 ? args.indexOf('-f') : args.indexOf('--file')
  if (fileIdx !== -1 && args[fileIdx + 1]) {
    fileOverride = args[fileIdx + 1]
  }

  const positional: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--type' || arg === '-f' || arg === '--file') {
      i++
      continue
    }
    if (arg.startsWith('-')) continue
    positional.push(arg)
  }

  const repoDir = isGlobal || fileOverride ? null : await resolveRepoRoot(cwd)
  const targetFile =
    fileOverride ||
    (isGlobal ? getGlobalConfigPath(env) : repoDir ? path.join(repoDir, '.git', 'config') : getGlobalConfigPath(env))

  if (isList) {
    const entries = isLocal && repoDir
      ? await readLocalConfigEntries(repoDir)
      : isGlobal
        ? await readIniFile(getGlobalConfigPath(env))
        : [
            ...(await readIniFile(getGlobalConfigPath(env))),
            ...(repoDir ? await readLocalConfigEntries(repoDir) : [])
          ]
    const delim = nullSep ? '\0' : '\n'
    const sep = nullSep ? '\n' : '='
    const out = entries.map(e => `${formatFullConfigKey(e)}${sep}${e.value}${delim}`).join('')
    return { stdout: out, stderr: '', exitCode: 0 }
  }

  const key = positional[0]
  if (!key) return { stdout: '', stderr: '', exitCode: 128 }

  if (isUnset) {
    const parsed = parseConfigKeyPath(key)
    const entries = await readIniFile(targetFile)
    const filtered = entries.filter(
      e =>
        !(
          e.section === parsed.section &&
          (e.subsection ?? '') === (parsed.subsection ?? '') &&
          e.key.toLowerCase() === parsed.key.toLowerCase()
        )
    )
    await writeIniFile(targetFile, filtered)
    return { stdout: '', stderr: '', exitCode: 0 }
  }

  if (positional.length >= 2) {
    const value = positional[1]
    if (repoDir && !isGlobal && !fileOverride && !isAdd) {
      await git.setConfig({ fs: ohosFs, dir: repoDir, path: key, value, append: isAdd })
    } else {
      const parsed = parseConfigKeyPath(key)
      const entries = await readIniFile(targetFile)
      const next = isAdd
        ? [...entries, { ...parsed, value }]
        : [
            ...entries.filter(
              e =>
                !(
                  e.section === parsed.section &&
                  (e.subsection ?? '') === (parsed.subsection ?? '') &&
                  e.key.toLowerCase() === parsed.key.toLowerCase()
                )
            ),
            { ...parsed, value }
          ]
      await writeIniFile(targetFile, next)
    }
    return { stdout: '', stderr: '', exitCode: 0 }
  }

  const found = await getConfigSingleValue(repoDir, key, isLocal, env)
  if (found === null) {
    return { stdout: '', stderr: '', exitCode: 1 }
  }
  const formatted = isBoolType ? normalizeBoolString(found) : found
  return {
    stdout: `${formatted}${nullSep ? '\0' : '\n'}`,
    stderr: '',
    exitCode: 0
  }
}

const handleVar = async (
  args: string[],
  cwd: string,
  env?: Record<string, string | undefined>
): Promise<OhosGitExecResult> => {
  const varName = args[0]
  const dir = await resolveRepoRoot(cwd)
  if (varName === 'GIT_AUTHOR_IDENT' || varName === 'GIT_COMMITTER_IDENT') {
    const name =
      (varName === 'GIT_AUTHOR_IDENT' ? env?.GIT_AUTHOR_NAME : env?.GIT_COMMITTER_NAME) ||
      (await getConfigSingleValue(dir, 'user.name', false, env))
    const email =
      (varName === 'GIT_AUTHOR_IDENT' ? env?.GIT_AUTHOR_EMAIL : env?.GIT_COMMITTER_EMAIL) ||
      (await getConfigSingleValue(dir, 'user.email', false, env))
    if (!name || !email) {
      return {
        stdout: '',
        stderr: 'fatal: empty ident name not allowed\n',
        exitCode: 128
      }
    }
    const ts = Math.floor(Date.now() / 1000)
    return {
      stdout: `${name} <${email}> ${ts} +0000\n`,
      stderr: '',
      exitCode: 0
    }
  }
  return { stdout: '', stderr: '', exitCode: 1 }
}

const handleRemote = async (args: string[], cwd: string): Promise<OhosGitExecResult> => {
  const dir = await resolveRepoRoot(cwd)
  if (!dir) return { stdout: '', stderr: 'fatal: not a git repository\n', exitCode: 128 }

  const sub = args[0]
  if (!sub || sub === '-v') {
    const remotes = await git.listRemotes({ fs: ohosFs, dir })
    if (sub === '-v') {
      const out = remotes.map(r => `${r.remote}\t${r.url} (fetch)\n${r.remote}\t${r.url} (push)\n`).join('')
      return { stdout: out, stderr: '', exitCode: 0 }
    }
    return { stdout: remotes.map(r => r.remote).join('\n') + (remotes.length ? '\n' : ''), stderr: '', exitCode: 0 }
  }

  if (sub === 'add' && args[1] && args[2]) {
    await git.addRemote({ fs: ohosFs, dir, remote: args[1], url: args[2] })
    return { stdout: '', stderr: '', exitCode: 0 }
  }

  if ((sub === 'remove' || sub === 'rm') && args[1]) {
    await git.deleteRemote({ fs: ohosFs, dir, remote: args[1] })
    return { stdout: '', stderr: '', exitCode: 0 }
  }

  if (sub === 'set-url' && args[1] && args[2]) {
    await git.addRemote({ fs: ohosFs, dir, remote: args[1], url: args[2], force: true })
    return { stdout: '', stderr: '', exitCode: 0 }
  }

  if (sub === 'get-url' && args[1]) {
    const remotes = await git.listRemotes({ fs: ohosFs, dir })
    const found = remotes.find(r => r.remote === args[1])
    if (!found) {
      return { stdout: '', stderr: `fatal: No such remote '${args[1]}'\n`, exitCode: 2 }
    }
    return { stdout: `${found.url}\n`, stderr: '', exitCode: 0 }
  }

  if (sub === 'set-head' && args[1]) {
    return { stdout: '', stderr: '', exitCode: 0 }
  }

  return { stdout: '', stderr: '', exitCode: 0 }
}

const handleStatus = async (args: string[], cwd: string): Promise<OhosGitExecResult> => {
  const dir = await resolveRepoRoot(cwd)
  if (!dir) return { stdout: '', stderr: 'fatal: not a git repository\n', exitCode: 128 }

  const showBranch = args.includes('--branch') || args.includes('-b')
  const nullTerm = args.includes('-z')
  const sep = nullTerm ? '\0' : '\n'
  const chunks: string[] = []

  if (showBranch) {
    let headOid: string | null = null
    try {
      headOid = await git.resolveRef({ fs: ohosFs, dir, ref: 'HEAD' })
    } catch {
      headOid = null
    }
    const branch = await git.currentBranch({ fs: ohosFs, dir, fullname: false })
    chunks.push(`# branch.oid ${headOid || '(initial)'}${sep}`)
    chunks.push(`# branch.head ${branch || '(detached)'}${sep}`)
    if (branch) {
      const remote = await getConfigSingleValue(dir, `branch.${branch}.remote`, true)
      const mergeRef = await getConfigSingleValue(dir, `branch.${branch}.merge`, true)
      if (remote && mergeRef) {
        const upstream = `${remote}/${mergeRef.replace(/^refs\/heads\//, '')}`
        chunks.push(`# branch.upstream ${upstream}${sep}`)
        if (headOid) {
          const ab = await countAheadBehind(dir, branch, `refs/remotes/${upstream}`)
          if (ab) {
            chunks.push(`# branch.ab +${ab.ahead} -${ab.behind}${sep}`)
          }
        }
      }
    }
  }

  const matrix = await git.statusMatrix({ fs: ohosFs, dir })
  for (const [filepath, head, workdir, stage] of matrix) {
    if (head === 1 && workdir === 1 && stage === 1) continue

    if (head === 0 && workdir === 2 && stage === 0) {
      chunks.push(`? ${filepath}${sep}`)
      continue
    }

    let x = '.'
    let y = '.'
    if (head === 0 && stage >= 2) {
      x = 'A'
      y = stage === 3 ? 'M' : workdir === 0 ? 'D' : '.'
    } else if (head === 1 && stage === 0) {
      x = 'D'
      y = workdir > 0 ? '?' : '.'
    } else if (head === 1 && stage === 1) {
      x = '.'
      if (workdir === 0) y = 'D'
      else if (workdir === 2) y = 'M'
    } else if (head === 1 && stage >= 2) {
      x = 'M'
      if (workdir === 0) y = 'D'
      else if (stage === 3) y = 'M'
    }

    if (x === '.' && y === '.') continue
    if (x === 'D' && workdir > 0) {
      chunks.push(`1 D. N... 100644 000000 000000 ${'0'.repeat(40)} ${'0'.repeat(40)} ${filepath}${sep}`)
      chunks.push(`? ${filepath}${sep}`)
    } else {
      chunks.push(
        `1 ${x}${y} N... 100644 100644 100644 ${'0'.repeat(40)} ${'0'.repeat(40)} ${filepath}${sep}`
      )
    }
  }

  return { stdout: chunks.join(''), stderr: '', exitCode: 0 }
}

const buildUnifiedDiffOutput = (
  relPath: string,
  oldBuf: Buffer | null,
  newBuf: Buffer | null
): { patch: string; added: number; deleted: number; binary: boolean } => {
  const isNew = oldBuf === null
  const isDeleted = newBuf === null
  const binary = Boolean((oldBuf && isBinaryBuffer(oldBuf)) || (newBuf && isBinaryBuffer(newBuf)))
  const cleanPath = relPath.replace(/^\/+/, '')

  const headerLines = [`diff --git a/${cleanPath} b/${cleanPath}`]
  if (isNew) {
    headerLines.push('new file mode 100644')
  } else if (isDeleted) {
    headerLines.push('deleted file mode 100644')
  }

  if (binary) {
    headerLines.push(`Binary files ${isNew ? '/dev/null' : `a/${cleanPath}`} and ${isDeleted ? '/dev/null' : `b/${cleanPath}`} differ`)
    return { patch: headerLines.join('\n') + '\n', added: 0, deleted: 0, binary: true }
  }

  const oldText = oldBuf ? oldBuf.toString('utf8') : ''
  const newText = newBuf ? newBuf.toString('utf8') : ''

  let added = 0
  let deleted = 0
  for (const part of diffLines(oldText, newText)) {
    const count = part.count || 0
    if (part.added) added += count
    else if (part.removed) deleted += count
  }

  const patchText = createTwoFilesPatch(
    isNew ? '/dev/null' : `a/${cleanPath}`,
    isDeleted ? '/dev/null' : `b/${cleanPath}`,
    oldText,
    newText,
    '',
    '',
    { context: 3 }
  )
  // Strip `createTwoFilesPatch`'s `===...` banner line; keep from `--- ` onward
  const idx = patchText.indexOf('--- ')
  const body = idx >= 0 ? patchText.slice(idx) : patchText
  headerLines.push(`--- ${isNew ? '/dev/null' : `a/${cleanPath}`}`)
  headerLines.push(`+++ ${isDeleted ? '/dev/null' : `b/${cleanPath}`}`)
  const hunkIdx = body.indexOf('@@')
  const hunks = hunkIdx >= 0 ? body.slice(hunkIdx) : ''
  if (!hunks) {
    return { patch: '', added: 0, deleted: 0, binary: false }
  }
  return {
    patch: `${headerLines.join('\n')}\n${hunks.endsWith('\n') ? hunks : hunks + '\n'}`,
    added,
    deleted,
    binary: false
  }
}

const cleanPathSpec = (p: string): string => p.replace(/^:\([^)]*\)/, '')

const buildPatchWithRawOutput = async (
  dir: string,
  oldRef: string | null,
  newRef: string | null,
  rawTargetFile: string,
  isPatchWithRaw: boolean
): Promise<string> => {
  const targetFile = cleanPathSpec(rawTargetFile)
  const oldBuf = oldRef ? await readBlobAtCommit(dir, oldRef, targetFile) : null
  let newBuf: Buffer | null = null
  if (newRef) {
    newBuf = await readBlobAtCommit(dir, newRef, targetFile)
  } else {
    const absPath = path.join(dir, targetFile)
    try {
      newBuf = await fsPromises.readFile(absPath)
    } catch {
      newBuf = null
    }
  }
  const { patch } = buildUnifiedDiffOutput(targetFile, oldBuf, newBuf)
  const status = !oldBuf ? 'A' : !newBuf ? 'D' : 'M'
  return isPatchWithRaw
    ? `:100644 100644 ${'0'.repeat(40)} ${'0'.repeat(40)} ${status}\0${targetFile}\0\0${patch}`
    : patch
}

const handleDiff = async (
  args: string[],
  cwd: string,
  options?: OhosGitExecOptions
): Promise<OhosGitExecResult> => {
  const dir = await resolveRepoRoot(cwd)
  if (!dir) return { stdout: '', stderr: 'fatal: not a git repository\n', exitCode: 128 }

  if (args.includes('--check')) {
    return { stdout: '', stderr: '', exitCode: 0 }
  }

  const sepIdx = args.indexOf('--')
  const beforeDash = sepIdx >= 0 ? args.slice(0, sepIdx) : args
  const pathSpecs = sepIdx >= 0 ? args.slice(sepIdx + 1) : []
  const isNoIndex = beforeDash.includes('--no-index')
  const isRawNumstat = beforeDash.includes('--raw') && beforeDash.includes('--numstat')
  const isPatchWithRaw = beforeDash.includes('--patch-with-raw')
  const refs = beforeDash.filter(a => !a.startsWith('-'))

  if (isNoIndex && pathSpecs.length >= 2) {
    const filePath = pathSpecs[1]
    const absPath = path.isAbsolute(filePath) ? filePath : path.join(dir, filePath)
    let fileBuf: Buffer | null = null
    try {
      fileBuf = await fsPromises.readFile(absPath)
    } catch {
      fileBuf = null
    }
    const { patch } = buildUnifiedDiffOutput(filePath, null, fileBuf)
    const out = isPatchWithRaw
      ? `:000000 100644 ${'0'.repeat(40)} ${'0'.repeat(40)} A\0${filePath}\0\0${patch}`
      : patch
    return {
      stdout: encodeResultStdout(out, options?.encoding),
      stderr: '',
      exitCode: patch ? 1 : 0
    }
  }

  if (isRawNumstat && refs.length >= 2) {
    const [oldRef, newRef] = refs
    const combined = await buildRawNumstatOutput(dir, oldRef, newRef)
    return {
      stdout: encodeResultStdout(combined, options?.encoding),
      stderr: '',
      exitCode: 0
    }
  }

  // Single file diff (working dir vs HEAD/ref, or commit vs commit)
  const targetFile = pathSpecs[0]
  if (targetFile) {
    if (refs.length >= 2) {
      let [oldRef, newRef] = refs
      if (beforeDash.includes('--merge-base')) {
        const [oidA, oidB] = await Promise.all([resolveRefSafe(dir, oldRef), resolveRefSafe(dir, newRef)])
        if (oidA && oidB) {
          const bases = await git.findMergeBase({ fs: ohosFs, dir, oids: [oidA, oidB] }).catch(() => [] as string[])
          if (bases[0]) oldRef = bases[0]
        }
      }
      const out = await buildPatchWithRawOutput(dir, oldRef, newRef, targetFile, isPatchWithRaw)
      return { stdout: encodeResultStdout(out, options?.encoding), stderr: '', exitCode: 0 }
    }

    const baseRef = refs[0] || 'HEAD'
    const out = await buildPatchWithRawOutput(dir, baseRef, null, targetFile, isPatchWithRaw)
    return { stdout: encodeResultStdout(out, options?.encoding), stderr: '', exitCode: 0 }
  }

  return { stdout: encodeResultStdout('', options?.encoding), stderr: '', exitCode: 0 }
}

const handleDiffIndex = async (args: string[], cwd: string): Promise<OhosGitExecResult> => {
  const dir = await resolveRepoRoot(cwd)
  if (!dir) return { stdout: '', stderr: 'fatal: not a git repository\n', exitCode: 128 }

  const ref = args.find(a => !a.startsWith('-') && a !== '--') || 'HEAD'
  if (ref === 'HEAD') {
    const headOid = await resolveRefSafe(dir, 'HEAD')
    if (!headOid) {
      return { stdout: '', stderr: `fatal: bad revision 'HEAD'\n`, exitCode: 128 }
    }
  }

  const refOid = ref === NULL_TREE_SHA ? null : await resolveRefSafe(dir, ref)
  if (ref !== NULL_TREE_SHA && !refOid) {
    return { stdout: '', stderr: `fatal: bad revision '${ref}'\n`, exitCode: 128 }
  }

  const refMap = await collectBlobMapForTree(dir, refOid)
  const stageMap = new Map<string, string>()
  await git.walk({
    fs: ohosFs,
    dir,
    trees: [git.STAGE()],
    map: async (filepath, [entry]) => {
      if (!entry || filepath === '.') return
      if ((await entry.type()) === 'blob') {
        stageMap.set(filepath, await entry.oid())
      }
    }
  })

  const out: string[] = []
  const allPaths = Array.from(new Set([...refMap.keys(), ...stageMap.keys()])).sort()
  for (const p of allPaths) {
    const r = refMap.get(p)
    const s = stageMap.get(p)
    if (!r && s) out.push(`A\0${p}\0`)
    else if (r && !s) out.push(`D\0${p}\0`)
    else if (r && s && r !== s) out.push(`M\0${p}\0`)
  }
  return { stdout: out.join(''), stderr: '', exitCode: 0 }
}

const buildRawNumstatOutput = async (
  dir: string,
  oldRef: string,
  newRef: string
): Promise<string> => {
  const [oldMap, newMap] = await Promise.all([
    collectBlobMapForTree(dir, oldRef),
    collectBlobMapForTree(dir, newRef)
  ])
  const allPaths = Array.from(new Set([...oldMap.keys(), ...newMap.keys()])).sort()
  const rawParts: string[] = []
  const numstatParts: string[] = []
  const oldCommitOid = oldRef === NULL_TREE_SHA ? null : await resolveRefSafe(dir, oldRef)
  const newCommitOid = newRef === NULL_TREE_SHA ? null : await resolveRefSafe(dir, newRef)

  for (const filePath of allPaths) {
    const oldOid = oldMap.get(filePath)
    const newOid = newMap.get(filePath)
    if (oldOid === newOid) continue

    let status = 'M'
    let srcMode = '100644'
    let dstMode = '100644'
    if (!oldOid) {
      status = 'A'
      srcMode = '000000'
    } else if (!newOid) {
      status = 'D'
      dstMode = '000000'
    }
    rawParts.push(`:${srcMode} ${dstMode} ${oldOid || '0'.repeat(40)} ${newOid || '0'.repeat(40)} ${status}\0${filePath}\0`)

    const oldBuf = oldOid && oldCommitOid ? await readBlobAtCommit(dir, oldCommitOid, filePath) : null
    const newBuf = newOid && newCommitOid ? await readBlobAtCommit(dir, newCommitOid, filePath) : null
    const diffRes = buildUnifiedDiffOutput(filePath, oldBuf, newBuf)
    if (diffRes.binary) {
      numstatParts.push(`-\t-\t${filePath}\0`)
    } else {
      numstatParts.push(`${diffRes.added}\t${diffRes.deleted}\t${filePath}\0`)
    }
  }

  return rawParts.join('') + numstatParts.join('')
}

const formatCommitWithTemplate = (
  c: {
    oid: string
    commit: {
      tree: string
      parent: string[]
      message: string
      author: { name: string; email: string; timestamp: number; timezoneOffset: number }
      committer: { name: string; email: string; timestamp: number; timezoneOffset: number }
    }
  },
  template: string,
  branchHeadMap: Map<string, string[]>
): string => {
  const msgLines = c.commit.message.replace(/\r\n/g, '\n').split('\n')
  const summary = msgLines[0] || ''
  const body = msgLines.slice(1).join('\n').trim()
  const refs = (branchHeadMap.get(c.oid) || []).join(', ')
  const authorDate = formatRawDate(c.commit.author.timestamp, c.commit.author.timezoneOffset)
  const committerDate = formatRawDate(c.commit.committer.timestamp, c.commit.committer.timezoneOffset)

  return template
    .replace(/%H/g, c.oid)
    .replace(/%h/g, c.oid.slice(0, 7))
    .replace(/%T/g, c.commit.tree)
    .replace(/%P/g, c.commit.parent.join(' '))
    .replace(/%s/g, summary)
    .replace(/%b/g, body)
    .replace(/%B/g, c.commit.message)
    .replace(/%an/g, c.commit.author.name)
    .replace(/%ae/g, c.commit.author.email)
    .replace(/%ad/g, authorDate)
    .replace(/%at/g, String(c.commit.author.timestamp))
    .replace(/%cn/g, c.commit.committer.name)
    .replace(/%ce/g, c.commit.committer.email)
    .replace(/%cd/g, committerDate)
    .replace(/%ct/g, String(c.commit.committer.timestamp))
    .replace(/%\(trailers:[^)]*\)/g, '')
    .replace(/%D/g, refs)
}

const handleLog = async (
  args: string[],
  cwd: string,
  options?: OhosGitExecOptions
): Promise<OhosGitExecResult> => {
  const dir = await resolveRepoRoot(cwd)
  if (!dir) return { stdout: '', stderr: 'fatal: not a git repository\n', exitCode: 128 }

  let maxCount = 100
  let skip = 0
  let format = '%H%n%s'
  const sepIdx = args.indexOf('--')
  const beforeDash = sepIdx >= 0 ? args.slice(0, sepIdx) : args
  const pathSpecs = sepIdx >= 0 ? args.slice(sepIdx + 1) : []
  const positionalRefs: string[] = []

  for (let i = 0; i < beforeDash.length; i++) {
    const a = beforeDash[i]
    if (a.startsWith('--max-count=')) {
      maxCount = parseInt(a.slice('--max-count='.length), 10) || 100
    } else if (a === '-n' && beforeDash[i + 1]) {
      maxCount = parseInt(beforeDash[++i], 10) || 100
    } else if (/^-\d+$/.test(a)) {
      maxCount = parseInt(a.slice(1), 10) || 100
    } else if (a.startsWith('--skip=')) {
      skip = parseInt(a.slice('--skip='.length), 10) || 0
    } else if (a.startsWith('--format=')) {
      format = a.slice('--format='.length)
    } else if (a.startsWith('--pretty=')) {
      format = a.slice('--pretty='.length)
    } else if (!a.startsWith('-')) {
      positionalRefs.push(a)
    }
  }

  const isRawNumstat = beforeDash.includes('--raw') && beforeDash.includes('--numstat')
  const isPatchWithRaw = beforeDash.includes('--patch-with-raw')
  if (isRawNumstat || isPatchWithRaw) {
    const targetRef = positionalRefs[0] || 'HEAD'
    const commitOid = await resolveRefSafe(dir, targetRef)
    if (!commitOid) {
      return { stdout: '', stderr: `fatal: bad revision '${targetRef}'\n`, exitCode: 128 }
    }
    const commitObj = await git.readCommit({ fs: ohosFs, dir, oid: commitOid })
    const parentRef = commitObj.commit.parent[0] || NULL_TREE_SHA
    if (isRawNumstat) {
      const combined = await buildRawNumstatOutput(dir, parentRef, commitOid)
      return {
        stdout: encodeResultStdout(combined, options?.encoding),
        stderr: '',
        exitCode: 0
      }
    }
    const targetFile = pathSpecs[0]
    if (!targetFile) {
      return { stdout: encodeResultStdout('', options?.encoding), stderr: '', exitCode: 0 }
    }
    const out = await buildPatchWithRawOutput(dir, parentRef, commitOid, targetFile, true)
    return {
      stdout: encodeResultStdout(out, options?.encoding),
      stderr: '',
      exitCode: 0
    }
  }

  const branchHeadMap = new Map<string, string[]>()
  const allBranches = await git.listBranches({ fs: ohosFs, dir })
  const current = await git.currentBranch({ fs: ohosFs, dir, fullname: false })
  for (const br of allBranches) {
    const oid = await resolveRefSafe(dir, br)
    if (oid) {
      const list = branchHeadMap.get(oid) || []
      list.push(br === current ? `HEAD -> ${br}` : br)
      branchHeadMap.set(oid, list)
    }
  }

  const tags = await git.listTags({ fs: ohosFs, dir }).catch(() => [] as string[])
  for (const tag of tags) {
    const oid = await resolveRefSafe(dir, `refs/tags/${tag}`)
    if (oid) {
      const list = branchHeadMap.get(oid) || []
      list.push(`tag: ${tag}`)
      branchHeadMap.set(oid, list)
    }
  }

  const useNull = args.includes('-z')
  const isRawFormatPrefix = format.startsWith('format:')
  const template = parseFormatEscapes(format)

  if (beforeDash.includes('--stdin') && options?.stdin) {
    const inputShas = options.stdin
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(Boolean)
    const formatted: string[] = []
    for (const sha of inputShas) {
      const resolved = await resolveRefSafe(dir, sha)
      if (!resolved) continue
      const c = await git.readCommit({ fs: ohosFs, dir, oid: resolved })
      formatted.push(formatCommitWithTemplate(c, template, branchHeadMap))
    }
    const out = useNull
      ? (isRawFormatPrefix ? formatted.join('\0') : formatted.map(s => s + '\0').join(''))
      : formatted.map(s => s + '\n').join('')
    return { stdout: encodeResultStdout(out, options?.encoding), stderr: '', exitCode: 0 }
  }

  let refSpec = positionalRefs[0] || 'HEAD'
  let excludeRef: string | null = null
  if (refSpec.includes('..')) {
    const [fromRef, toRef] = refSpec.split('..')
    excludeRef = fromRef || null
    refSpec = toRef || 'HEAD'
  }

  const resolvedTarget = await resolveRefSafe(dir, refSpec)
  if (!resolvedTarget) {
    return { stdout: '', stderr: `fatal: your current branch does not have any commits yet\n`, exitCode: 128 }
  }

  let excludeSet: Set<string> | null = null
  if (excludeRef) {
    const exOid = await resolveRefSafe(dir, excludeRef)
    if (exOid) {
      const exCommits = await git.log({ fs: ohosFs, dir, ref: exOid, depth: 1000 })
      excludeSet = new Set(exCommits.map(c => c.oid))
    }
  }

  const commits = await git.log({
    fs: ohosFs,
    dir,
    ref: resolvedTarget,
    filepath: pathSpecs[0],
    depth: maxCount + skip + 50
  })

  const filtered = excludeSet ? commits.filter(c => !excludeSet!.has(c.oid)) : commits
  const sliced = filtered.slice(skip, skip + maxCount)
  const recordSep = useNull ? '\0' : '\n'
  const lines = sliced.map(c => formatCommitWithTemplate(c, template, branchHeadMap) + recordSep)

  return {
    stdout: encodeResultStdout(lines.join(''), options?.encoding),
    stderr: '',
    exitCode: 0
  }
}

const handleForEachRef = async (
  args: string[],
  cwd: string,
  commandName: 'for-each-ref' | 'branch'
): Promise<OhosGitExecResult> => {
  const dir = await resolveRepoRoot(cwd)
  if (!dir) return { stdout: '', stderr: 'fatal: not a git repository\n', exitCode: 128 }

  let format = '%(objectname) %(refname)'
  const prefixes: string[] = []
  for (const a of args) {
    if (a.startsWith('--format=')) {
      format = a.slice('--format='.length)
    } else if (!a.startsWith('-')) {
      prefixes.push(a)
    }
  }
  if (commandName === 'branch' && prefixes.length === 0) {
    prefixes.push('refs/heads/')
  }

  const headBranch = await git.currentBranch({ fs: ohosFs, dir, fullname: false })
  const headFullRef = headBranch ? `refs/heads/${headBranch}` : ''

  interface RefRecord {
    fullRef: string
    shortRef: string
    oid: string
    symref: string
    upstreamFull: string
    upstreamShort: string
    ts: number
  }

  const records: RefRecord[] = []
  const wantPrefix = (full: string) =>
    prefixes.length === 0 || prefixes.some(p => full.startsWith(p) || p.startsWith(full))

  // Local branches
  if (wantPrefix('refs/heads')) {
    const locals = await git.listBranches({ fs: ohosFs, dir })
    for (const b of locals) {
      const fullRef = `refs/heads/${b}`
      if (!wantPrefix(fullRef)) continue
      const oid = (await resolveRefSafe(dir, fullRef)) || ''
      let ts = 0
      if (oid) {
        const c = await git.readCommit({ fs: ohosFs, dir, oid }).catch(() => null)
        ts = c?.commit.committer.timestamp || 0
      }
      const remote = await getConfigSingleValue(dir, `branch.${b}.remote`, true)
      const mergeRef = await getConfigSingleValue(dir, `branch.${b}.merge`, true)
      const upstreamShort =
        remote && mergeRef ? `${remote}/${mergeRef.replace(/^refs\/heads\//, '')}` : ''
      records.push({
        fullRef,
        shortRef: b,
        oid,
        symref: '',
        upstreamFull: upstreamShort ? `refs/remotes/${upstreamShort}` : '',
        upstreamShort,
        ts
      })
    }
  }

  // Remote branches
  if (wantPrefix('refs/remotes')) {
    const remotes = await git.listRemotes({ fs: ohosFs, dir })
    for (const r of remotes) {
      const rBranches = await git.listBranches({ fs: ohosFs, dir, remote: r.remote }).catch(() => [] as string[])
      for (const b of rBranches) {
        if (b === 'HEAD') continue
        const shortRef = `${r.remote}/${b}`
        const fullRef = `refs/remotes/${shortRef}`
        if (!wantPrefix(fullRef)) continue
        const oid = (await resolveRefSafe(dir, fullRef)) || ''
        let ts = 0
        if (oid) {
          const c = await git.readCommit({ fs: ohosFs, dir, oid }).catch(() => null)
          ts = c?.commit.committer.timestamp || 0
        }
        records.push({
          fullRef,
          shortRef,
          oid,
          symref: '',
          upstreamFull: '',
          upstreamShort: '',
          ts
        })
      }
    }
  }

  // Tags
  if (wantPrefix('refs/tags')) {
    const tags = await git.listTags({ fs: ohosFs, dir }).catch(() => [] as string[])
    for (const t of tags) {
      const fullRef = `refs/tags/${t}`
      if (!wantPrefix(fullRef)) continue
      const oid = (await resolveRefSafe(dir, fullRef)) || ''
      records.push({
        fullRef,
        shortRef: t,
        oid,
        symref: '',
        upstreamFull: '',
        upstreamShort: '',
        ts: 0
      })
    }
  }

  const template = parseFormatEscapes(format)
  const recordSep = args.includes('-z') ? '\0' : '\n'
  const out = records
    .map(rec =>
      template
        .replace(/%\(refname:short\)/g, rec.shortRef)
        .replace(/%\(refname:lstrip=\d+\)/g, rec.shortRef)
        .replace(/%\(refname\)/g, rec.fullRef)
        .replace(/%\(objectname\)/g, rec.oid)
        .replace(/%\(symref\)/g, rec.symref)
        .replace(/%\(upstream:short\)/g, rec.upstreamShort)
        .replace(/%\(upstream\)/g, rec.upstreamFull)
        .replace(/%\(HEAD\)/g, rec.fullRef === headFullRef ? '*' : ' ')
        .replace(/%\(committerdate:unix\)/g, String(rec.ts))
        .replace(/%\([^)]*\)/g, '') + recordSep
    )
    .join('')

  return { stdout: out, stderr: '', exitCode: 0 }
}

const handleBranch = async (args: string[], cwd: string): Promise<OhosGitExecResult> => {
  const dir = await resolveRepoRoot(cwd)
  if (!dir) return { stdout: '', stderr: 'fatal: not a git repository\n', exitCode: 128 }

  if (args.some(a => a.startsWith('--format='))) {
    return handleForEachRef(args, cwd, 'branch')
  }

  if (args.includes('--merged')) {
    const current = await git.currentBranch({ fs: ohosFs, dir, fullname: false })
    return { stdout: current ? `${current}\n` : '', stderr: '', exitCode: 0 }
  }

  if (args.includes('-D') || args.includes('-d')) {
    const target = args.filter(a => !a.startsWith('-')).pop()
    if (!target) return { stdout: '', stderr: 'fatal: branch name required\n', exitCode: 128 }
    await git.deleteBranch({ fs: ohosFs, dir, ref: target })
    return { stdout: '', stderr: '', exitCode: 0 }
  }

  if (args.includes('-m') || args.includes('-M')) {
    const names = args.filter(a => !a.startsWith('-'))
    if (names.length >= 2) {
      await git.renameBranch({ fs: ohosFs, dir, oldref: names[0], ref: names[1], checkout: true })
    }
    return { stdout: '', stderr: '', exitCode: 0 }
  }

  const positional = args.filter(a => !a.startsWith('-'))
  if (positional.length >= 1) {
    const name = positional[0]
    const startPoint = positional[1]
    const object = startPoint ? (await resolveRefSafe(dir, startPoint)) ?? undefined : undefined
    await git.branch({ fs: ohosFs, dir, ref: name, object, checkout: false })
    return { stdout: '', stderr: '', exitCode: 0 }
  }

  const branches = await git.listBranches({ fs: ohosFs, dir })
  const current = await git.currentBranch({ fs: ohosFs, dir, fullname: false })
  return {
    stdout: branches.map(b => `${b === current ? '* ' : '  '}${b}\n`).join(''),
    stderr: '',
    exitCode: 0
  }
}

const handleCheckout = async (
  args: string[],
  cwd: string,
  options?: OhosGitExecOptions
): Promise<OhosGitExecResult> => {
  const dir = await resolveRepoRoot(cwd)
  if (!dir) return { stdout: '', stderr: 'fatal: not a git repository\n', exitCode: 128 }

  const sepIdx = args.indexOf('--')
  const beforeDash = sepIdx >= 0 ? args.slice(0, sepIdx) : args
  const filepaths = sepIdx >= 0 ? args.slice(sepIdx + 1) : []
  const createBranchFlag = beforeDash.includes('-b') || beforeDash.includes('-B')
  const force = beforeDash.includes('-f') || beforeDash.includes('--force') || beforeDash.includes('-B')
  const positional = beforeDash.filter(a => !a.startsWith('-'))

  if (filepaths.length > 0 && !createBranchFlag) {
    const ref = positional[0] || 'HEAD'
    await git.checkout({ fs: ohosFs, dir, ref, filepaths, force: true })
    return { stdout: '', stderr: '', exitCode: 0 }
  }

  const branchName = positional[0]
  if (!branchName) return { stdout: '', stderr: 'fatal: missing branch\n', exitCode: 128 }

  if (createBranchFlag) {
    const startPoint = positional[1]
    const object = startPoint ? (await resolveRefSafe(dir, startPoint)) ?? undefined : undefined
    await git.branch({ fs: ohosFs, dir, ref: branchName, object, force })
    await git.checkout({
      fs: ohosFs,
      dir,
      ref: branchName,
      force,
      onProgress: ev => emitProgress(options?.operationId, ev.phase, ev.loaded, ev.total)
    })
    return { stdout: '', stderr: '', exitCode: 0 }
  }

  await git.checkout({
    fs: ohosFs,
    dir,
    ref: branchName,
    force,
    onProgress: ev => emitProgress(options?.operationId, ev.phase, ev.loaded, ev.total)
  })
  return { stdout: '', stderr: '', exitCode: 0 }
}

const handleUpdateIndex = async (
  args: string[],
  cwd: string,
  options?: OhosGitExecOptions
): Promise<OhosGitExecResult> => {
  const dir = await resolveRepoRoot(cwd)
  if (!dir) return { stdout: '', stderr: 'fatal: not a git repository\n', exitCode: 128 }

  const useNull = args.includes('-z')
  let filepaths: string[] = []
  if (args.includes('--stdin')) {
    const raw = decodeStdin(options?.stdin)
    filepaths = raw.split(useNull ? '\0' : /\r?\n/).filter(Boolean)
  } else {
    const sepIdx = args.indexOf('--')
    filepaths = (sepIdx >= 0 ? args.slice(sepIdx + 1) : args.filter(a => !a.startsWith('-'))).filter(Boolean)
  }

  for (const filepath of filepaths) {
    const abs = path.join(dir, filepath)
    if (fs.existsSync(abs)) {
      await git.add({ fs: ohosFs, dir, filepath, force: true })
    } else {
      await git.remove({ fs: ohosFs, dir, filepath })
    }
  }
  return { stdout: '', stderr: '', exitCode: 0 }
}

const handleReset = async (args: string[], cwd: string): Promise<OhosGitExecResult> => {
  const dir = await resolveRepoRoot(cwd)
  if (!dir) return { stdout: '', stderr: 'fatal: not a git repository\n', exitCode: 128 }

  const sepIdx = args.indexOf('--')
  const beforeDash = sepIdx >= 0 ? args.slice(0, sepIdx) : args
  const filepaths = sepIdx >= 0 ? args.slice(sepIdx + 1).filter(Boolean) : []
  const ref = beforeDash.filter(a => !a.startsWith('-'))[0] || 'HEAD'

  if (beforeDash.includes('--hard')) {
    const headOid = await resolveRefSafe(dir, ref)
    if (!headOid) return { stdout: '', stderr: `fatal: failed to resolve ${ref}\n`, exitCode: 128 }
    await git.checkout({ fs: ohosFs, dir, ref: headOid, force: true })
    return { stdout: '', stderr: '', exitCode: 0 }
  }

  if (filepaths.length > 0) {
    for (const filepath of filepaths) {
      await git.resetIndex({ fs: ohosFs, dir, filepath, ref }).catch(() => undefined)
    }
    return { stdout: '', stderr: '', exitCode: 0 }
  }

  // `git reset HEAD --` (unstage all without altering workdir)
  const stageFiles: string[] = []
  await git.walk({
    fs: ohosFs,
    dir,
    trees: [git.STAGE()],
    map: async (filepath, [entry]) => {
      if (entry && filepath !== '.' && (await entry.type()) === 'blob') {
        stageFiles.push(filepath)
      }
    }
  })
  for (const filepath of stageFiles) {
    await git.resetIndex({ fs: ohosFs, dir, filepath, ref }).catch(() => undefined)
  }
  return { stdout: '', stderr: '', exitCode: 0 }
}

const handleCommit = async (
  args: string[],
  cwd: string,
  options?: OhosGitExecOptions
): Promise<OhosGitExecResult> => {
  const dir = await resolveRepoRoot(cwd)
  if (!dir) return { stdout: '', stderr: 'fatal: not a git repository\n', exitCode: 128 }

  let message = decodeStdin(options?.stdin)
  const msgIdx = args.indexOf('-m')
  if (msgIdx !== -1 && args[msgIdx + 1]) {
    message = args[msgIdx + 1]
  }
  const amend = args.includes('--amend')
  const name =
    options?.env?.GIT_AUTHOR_NAME ||
    (await getConfigSingleValue(dir, 'user.name', false, options?.env)) ||
    'MarkTextPro User'
  const email =
    options?.env?.GIT_AUTHOR_EMAIL ||
    (await getConfigSingleValue(dir, 'user.email', false, options?.env)) ||
    'user@marktextpro.local'

  const oid = await git.commit({
    fs: ohosFs,
    dir,
    message,
    amend,
    author: { name, email },
    committer: { name, email }
  })
  const branch = (await git.currentBranch({ fs: ohosFs, dir, fullname: false })) || 'HEAD'
  const summary = message.split(/\r?\n/)[0] || ''
  return {
    stdout: `[${branch} ${oid.slice(0, 7)}] ${summary}\n`,
    stderr: '',
    exitCode: 0
  }
}

const handleClone = async (
  args: string[],
  cwd: string,
  options?: OhosGitExecOptions
): Promise<OhosGitExecResult> => {
  let branch: string | undefined
  let depth: number | undefined
  const positional: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '-b' || a === '--branch') {
      branch = args[++i]
    } else if (a === '--depth') {
      depth = parseInt(args[++i], 10) || undefined
    } else if (a === '--') {
      positional.push(...args.slice(i + 1))
      break
    } else if (!a.startsWith('-')) {
      positional.push(a)
    }
  }
  const url = positional[0]
  const rawDest = positional[1]
  if (!url || !rawDest) {
    return { stdout: '', stderr: 'fatal: You must specify a repository and destination to clone.\n', exitCode: 128 }
  }
  const targetDir = path.isAbsolute(rawDest) ? rawDest : path.resolve(cwd, rawDest)
  await fsPromises.mkdir(targetDir, { recursive: true })

  await git.clone({
    fs: ohosFs,
    http: ohosHttp,
    dir: targetDir,
    url,
    ref: branch,
    depth,
    singleBranch: args.includes('--single-branch'),
    ...buildAuthCallbacks(options?.operationId, options?.env)
  })

  // Ensure branch.<default>.remote & merge are set so ahead/behind works immediately
  const clonedBranch = await git.currentBranch({ fs: ohosFs, dir: targetDir, fullname: false })
  if (clonedBranch) {
    await git.setConfig({ fs: ohosFs, dir: targetDir, path: `branch.${clonedBranch}.remote`, value: 'origin' })
    await git.setConfig({
      fs: ohosFs,
      dir: targetDir,
      path: `branch.${clonedBranch}.merge`,
      value: `refs/heads/${clonedBranch}`
    })
  }
  return { stdout: '', stderr: '', exitCode: 0 }
}

const handleFetch = async (
  args: string[],
  cwd: string,
  options?: OhosGitExecOptions
): Promise<OhosGitExecResult> => {
  const dir = await resolveRepoRoot(cwd)
  if (!dir) return { stdout: '', stderr: 'fatal: not a git repository\n', exitCode: 128 }

  const positional = args.filter(a => !a.startsWith('-'))
  const remote = positional[0] || 'origin'
  const ref = positional[1]
  await git.fetch({
    fs: ohosFs,
    http: ohosHttp,
    dir,
    remote,
    ref,
    prune: args.includes('--prune'),
    tags: args.includes('--tags'),
    ...buildAuthCallbacks(options?.operationId, options?.env)
  })
  return { stdout: '', stderr: '', exitCode: 0 }
}

const handlePull = async (
  args: string[],
  cwd: string,
  options?: OhosGitExecOptions
): Promise<OhosGitExecResult> => {
  const dir = await resolveRepoRoot(cwd)
  if (!dir) return { stdout: '', stderr: 'fatal: not a git repository\n', exitCode: 128 }

  const positional = args.filter(a => !a.startsWith('-'))
  const remote = positional[0] || 'origin'
  const name = (await getConfigSingleValue(dir, 'user.name', false, options?.env)) || 'MarkTextPro User'
  const email = (await getConfigSingleValue(dir, 'user.email', false, options?.env)) || 'user@marktextpro.local'

  await git.pull({
    fs: ohosFs,
    http: ohosHttp,
    dir,
    remote,
    fastForwardOnly: args.includes('--ff-only'),
    author: { name, email },
    committer: { name, email },
    ...buildAuthCallbacks(options?.operationId, options?.env)
  })
  return { stdout: '', stderr: '', exitCode: 0 }
}

const handlePush = async (
  args: string[],
  cwd: string,
  options?: OhosGitExecOptions
): Promise<OhosGitExecResult> => {
  const dir = await resolveRepoRoot(cwd)
  if (!dir) return { stdout: '', stderr: 'fatal: not a git repository\n', exitCode: 128 }

  const positional = args.filter(a => !a.startsWith('-'))
  const remote = positional[0] || 'origin'
  const refspec = positional[1]
  const current = await git.currentBranch({ fs: ohosFs, dir, fullname: false })
  let localRef = current || undefined
  let remoteRef = refspec
  let isDelete = args.includes('--delete')

  if (refspec && refspec.includes(':')) {
    const [src, dst] = refspec.split(':')
    if (!src) {
      isDelete = true
      remoteRef = dst
    } else {
      localRef = src
      remoteRef = dst
    }
  } else if (refspec) {
    localRef = refspec
    remoteRef = refspec
  }

  await git.push({
    fs: ohosFs,
    http: ohosHttp,
    dir,
    remote,
    ref: localRef,
    remoteRef,
    force: args.includes('--force') || args.includes('-f') || args.includes('--force-with-lease'),
    delete: isDelete,
    ...buildAuthCallbacks(options?.operationId, options?.env)
  })

  if ((args.includes('-u') || args.includes('--set-upstream')) && localRef && !isDelete) {
    const cleanBranch = localRef.replace(/^refs\/heads\//, '')
    await git.setConfig({ fs: ohosFs, dir, path: `branch.${cleanBranch}.remote`, value: remote })
    await git.setConfig({
      fs: ohosFs,
      dir,
      path: `branch.${cleanBranch}.merge`,
      value: `refs/heads/${(remoteRef || cleanBranch).replace(/^refs\/heads\//, '')}`
    })
  }
  return { stdout: '', stderr: '', exitCode: 0 }
}

const handleRevList = async (args: string[], cwd: string): Promise<OhosGitExecResult> => {
  const dir = await resolveRepoRoot(cwd)
  if (!dir) return { stdout: '', stderr: 'fatal: not a git repository\n', exitCode: 128 }

  const positional = args.filter(a => !a.startsWith('-') && a !== '--')
  const range = positional[0] || 'HEAD'

  if (args.includes('--left-right') && args.includes('--count')) {
    if (range.includes('...')) {
      const [left, right] = range.split('...')
      const ab = await countAheadBehind(dir, left || 'HEAD', right || 'HEAD')
      if (!ab) return { stdout: '', stderr: `fatal: bad revision '${range}'\n`, exitCode: 128 }
      return { stdout: `${ab.ahead}\t${ab.behind}\n`, stderr: '', exitCode: 0 }
    }
    if (range.includes('..')) {
      const [left, right] = range.split('..')
      const ab = await countAheadBehind(dir, left || 'HEAD', right || 'HEAD')
      if (!ab) return { stdout: '', stderr: `fatal: bad revision '${range}'\n`, exitCode: 128 }
      return { stdout: `0\t${ab.behind}\n`, stderr: '', exitCode: 0 }
    }
  }

  let targetRef = range
  let excludeRef: string | null = null
  if (range.includes('..')) {
    const [fromRef, toRef] = range.split('..')
    excludeRef = fromRef || null
    targetRef = toRef || 'HEAD'
  }
  const targetOid = await resolveRefSafe(dir, targetRef)
  if (!targetOid) return { stdout: '', stderr: `fatal: bad revision '${targetRef}'\n`, exitCode: 128 }

  let commits = await git.log({ fs: ohosFs, dir, ref: targetOid, depth: 1000 })
  if (excludeRef) {
    const exOid = await resolveRefSafe(dir, excludeRef)
    if (exOid) {
      const exList = await git.log({ fs: ohosFs, dir, ref: exOid, depth: 1000 })
      const exSet = new Set(exList.map(c => c.oid))
      commits = commits.filter(c => !exSet.has(c.oid))
    }
  }

  if (args.includes('--count')) {
    return { stdout: `${commits.length}\n`, stderr: '', exitCode: 0 }
  }
  if (args.includes('--reverse')) {
    commits = [...commits].reverse()
  }
  return {
    stdout: commits.map(c => `${c.oid}\n`).join(''),
    stderr: '',
    exitCode: 0
  }
}

const handleShow = async (
  args: string[],
  cwd: string,
  options?: OhosGitExecOptions
): Promise<OhosGitExecResult> => {
  const dir = await resolveRepoRoot(cwd)
  if (!dir) return { stdout: '', stderr: 'fatal: not a git repository\n', exitCode: 128 }

  const spec = args.find(a => !a.startsWith('-'))
  if (!spec) return { stdout: encodeResultStdout('', options?.encoding), stderr: '', exitCode: 1 }

  const colonIdx = spec.indexOf(':')
  if (colonIdx !== -1) {
    const ref = spec.slice(0, colonIdx) || 'HEAD'
    const filepath = spec.slice(colonIdx + 1)
    const buf = await readBlobAtCommit(dir, ref, filepath)
    if (!buf) {
      return {
        stdout: encodeResultStdout('', options?.encoding),
        stderr: `fatal: path '${filepath}' does not exist in '${ref}'\n`,
        exitCode: 128
      }
    }
    return { stdout: encodeResultStdout(buf, options?.encoding), stderr: '', exitCode: 0 }
  }

  // `git show -s --format=... <ref>`
  return handleLog(['-n', '1', ...args], cwd, options)
}

const handleLsRemote = async (
  args: string[],
  cwd: string,
  options?: OhosGitExecOptions
): Promise<OhosGitExecResult> => {
  const positional = args.filter(a => !a.startsWith('-'))
  const remoteOrUrl = positional[0]
  if (!remoteOrUrl) return { stdout: '', stderr: 'fatal: missing repository\n', exitCode: 128 }

  let url = remoteOrUrl
  if (!/^https?:\/\//i.test(url)) {
    const dir = await resolveRepoRoot(cwd)
    if (dir) {
      const remotes = await git.listRemotes({ fs: ohosFs, dir })
      const found = remotes.find(r => r.remote === remoteOrUrl)
      if (found) url = found.url
    }
  }
  const prefix = positional[1]
  const refs = await git.listServerRefs({
    http: ohosHttp,
    url,
    prefix: prefix?.startsWith('refs/') ? prefix : undefined,
    symrefs: args.includes('--symref'),
    ...buildAuthCallbacks(options?.operationId, options?.env)
  })
  const lines = refs.map(r => `${r.oid}\t${r.ref}\n`).join('')
  return { stdout: lines, stderr: '', exitCode: 0 }
}

const handleSymbolicRef = async (args: string[], cwd: string): Promise<OhosGitExecResult> => {
  const dir = await resolveRepoRoot(cwd)
  if (!dir) return { stdout: '', stderr: 'fatal: not a git repository\n', exitCode: 128 }
  const isShort = args.includes('--short')
  const ref = args.find(a => !a.startsWith('-')) || 'HEAD'

  if (ref === 'HEAD') {
    const branch = await git.currentBranch({ fs: ohosFs, dir, fullname: !isShort })
    if (!branch) return { stdout: '', stderr: 'fatal: ref HEAD is not a symbolic ref\n', exitCode: 128 }
    return { stdout: `${branch}\n`, stderr: '', exitCode: 0 }
  }

  // refs/remotes/<remote>/HEAD lookup
  const remoteHeadFile = path.join(dir, '.git', ref)
  try {
    const raw = (await fsPromises.readFile(remoteHeadFile, 'utf8')).trim()
    if (raw.startsWith('ref:')) {
      const target = raw.slice(4).trim()
      return {
        stdout: `${isShort ? target.replace(/^refs\/remotes\//, '') : target}\n`,
        stderr: '',
        exitCode: 0
      }
    }
  } catch {
    // ignore missing remote HEAD file
  }
  return { stdout: '', stderr: `fatal: ref ${ref} is not a symbolic ref\n`, exitCode: 128 }
}

const handleWorktree = async (args: string[], cwd: string): Promise<OhosGitExecResult> => {
  const dir = await resolveRepoRoot(cwd)
  if (!dir) return { stdout: '', stderr: 'fatal: not a git repository\n', exitCode: 128 }

  const sub = args.find(a => !a.startsWith('-')) || 'list'
  if (sub === 'list') {
    const headOid = (await resolveRefSafe(dir, 'HEAD')) || '0'.repeat(40)
    const branch = await git.currentBranch({ fs: ohosFs, dir, fullname: false })
    if (args.includes('-z')) {
      const fields = [
        `worktree ${dir}`,
        `HEAD ${headOid}`,
        branch ? `branch refs/heads/${branch}` : 'detached'
      ]
      return { stdout: `${fields.join('\0')}\0\0`, stderr: '', exitCode: 0 }
    }
    const label = branch ? `[${branch}]` : '(detached HEAD)'
    return { stdout: `${dir} ${headOid.slice(0, 7)} ${label}\n`, stderr: '', exitCode: 0 }
  }

  return { stdout: '', stderr: '', exitCode: 0 }
}

export const execOhosGit = async (
  rawArgs: string[],
  cwd: string,
  options?: OhosGitExecOptions
): Promise<OhosGitExecResult> => {
  const args = rawArgs.filter(a => a !== undefined && a !== null)
  // Strip global flags before subcommand (`-c k=v`, `-C dir`, `--git-dir`, `--no-optional-locks`, etc.)
  let idx = 0
  let effectiveCwd = cwd
  while (idx < args.length) {
    const a = args[idx]
    if (a === '-C' && args[idx + 1]) {
      effectiveCwd = path.resolve(effectiveCwd, args[idx + 1])
      idx += 2
      continue
    }
    if (a === '-c' && args[idx + 1]) {
      idx += 2
      continue
    }
    if (a === '--git-dir' && args[idx + 1]) {
      const gd = path.resolve(effectiveCwd, args[idx + 1])
      effectiveCwd = path.basename(gd) === '.git' ? path.dirname(gd) : gd
      idx += 2
      continue
    }
    if (a.startsWith('--git-dir=')) {
      const rawGd = a.slice('--git-dir='.length)
      const gd = path.resolve(effectiveCwd, rawGd)
      effectiveCwd = path.basename(gd) === '.git' ? path.dirname(gd) : gd
      idx++
      continue
    }
    if (a.startsWith('--work-tree=')) {
      idx++
      continue
    }
    if (a === '--no-optional-locks' || a === '--literal-pathspecs' || a === '--bare') {
      idx++
      continue
    }
    break
  }

  const cmd = args[idx]
  const rest = args.slice(idx + 1)

  if (!cmd && (args.includes('--version') || args.includes('-v'))) {
    return { stdout: 'git version 2.45.0\n', stderr: '', exitCode: 0 }
  }

  try {
    switch (cmd) {
      case 'version':
      case '--version':
        return { stdout: 'git version 2.45.0\n', stderr: '', exitCode: 0 }
      case 'var':
        return await handleVar(rest, effectiveCwd, options?.env)
      case 'rev-parse':
        return await handleRevParse(rest, effectiveCwd)
      case 'config':
        return await handleConfig(rest, effectiveCwd, options?.env)
      case 'init': {
        let defaultBranch = 'main'
        const bIdx = rest.indexOf('-b')
        if (bIdx !== -1 && rest[bIdx + 1]) defaultBranch = rest[bIdx + 1]
        await git.init({ fs: ohosFs, dir: effectiveCwd, defaultBranch })
        return { stdout: `Initialized empty Git repository in ${path.join(effectiveCwd, '.git')}/\n`, stderr: '', exitCode: 0 }
      }
      case 'clone':
        return await handleClone(rest, effectiveCwd, options)
      case 'remote':
        return await handleRemote(rest, effectiveCwd)
      case 'symbolic-ref':
        return await handleSymbolicRef(rest, effectiveCwd)
      case 'status':
        return await handleStatus(rest, effectiveCwd)
      case 'diff':
        return await handleDiff(rest, effectiveCwd, options)
      case 'diff-index':
        return await handleDiffIndex(rest, effectiveCwd)
      case 'log':
        return await handleLog(rest, effectiveCwd, options)
      case 'for-each-ref':
        return await handleForEachRef(rest, effectiveCwd, 'for-each-ref')
      case 'branch':
        return await handleBranch(rest, effectiveCwd)
      case 'checkout':
        return await handleCheckout(rest, effectiveCwd, options)
      case 'add': {
        const dir = await resolveRepoRoot(effectiveCwd)
        if (!dir) return { stdout: '', stderr: 'fatal: not a git repository\n', exitCode: 128 }
        const sep = rest.indexOf('--')
        const files = sep >= 0 ? rest.slice(sep + 1) : rest.filter(a => !a.startsWith('-'))
        if (rest.includes('-A') || rest.includes('--all') || files.includes('.')) {
          const matrix = await git.statusMatrix({ fs: ohosFs, dir })
          for (const [f, head, workdir, stage] of matrix) {
            if (head === 1 && workdir === 1 && stage === 1) continue
            if (workdir === 0) await git.remove({ fs: ohosFs, dir, filepath: f })
            else await git.add({ fs: ohosFs, dir, filepath: f })
          }
        } else {
          for (const f of files) {
            await git.add({ fs: ohosFs, dir, filepath: f })
          }
        }
        return { stdout: '', stderr: '', exitCode: 0 }
      }
      case 'update-index':
        return await handleUpdateIndex(rest, effectiveCwd, options)
      case 'reset':
        return await handleReset(rest, effectiveCwd)
      case 'rm': {
        const dir = await resolveRepoRoot(effectiveCwd)
        if (!dir) return { stdout: '', stderr: 'fatal: not a git repository\n', exitCode: 128 }
        const sep = rest.indexOf('--')
        const files = sep >= 0 ? rest.slice(sep + 1) : rest.filter(a => !a.startsWith('-'))
        for (const f of files) {
          await git.remove({ fs: ohosFs, dir, filepath: f })
        }
        return { stdout: '', stderr: '', exitCode: 0 }
      }
      case 'commit':
        return await handleCommit(rest, effectiveCwd, options)
      case 'fetch':
        return await handleFetch(rest, effectiveCwd, options)
      case 'pull':
        return await handlePull(rest, effectiveCwd, options)
      case 'push':
        return await handlePush(rest, effectiveCwd, options)
      case 'rev-list':
        return await handleRevList(rest, effectiveCwd)
      case 'merge-base': {
        const dir = await resolveRepoRoot(effectiveCwd)
        if (!dir) return { stdout: '', stderr: 'fatal: not a git repository\n', exitCode: 128 }
        const refs = rest.filter(a => !a.startsWith('-'))
        const oids = (await Promise.all(refs.map(r => resolveRefSafe(dir, r)))).filter(
          (v): v is string => Boolean(v)
        )
        if (oids.length < 2) return { stdout: '', stderr: '', exitCode: 1 }
        const bases = await git.findMergeBase({ fs: ohosFs, dir, oids })
        if (!bases.length) return { stdout: '', stderr: '', exitCode: 1 }
        return { stdout: `${bases[0]}\n`, stderr: '', exitCode: 0 }
      }
      case 'show':
        return await handleShow(rest, effectiveCwd, options)
      case 'ls-remote':
        return await handleLsRemote(rest, effectiveCwd, options)
      case 'tag': {
        const dir = await resolveRepoRoot(effectiveCwd)
        if (!dir) return { stdout: '', stderr: 'fatal: not a git repository\n', exitCode: 128 }
        if (rest.includes('-d')) {
          const name = rest.filter(a => !a.startsWith('-')).pop()
          if (name) await git.deleteTag({ fs: ohosFs, dir, ref: name })
          return { stdout: '', stderr: '', exitCode: 0 }
        }
        if (rest.some(a => a.startsWith('--format='))) {
          return handleForEachRef([...rest, 'refs/tags'], effectiveCwd, 'for-each-ref')
        }
        const positional = rest.filter(a => !a.startsWith('-'))
        if (positional.length === 0) {
          const tags = await git.listTags({ fs: ohosFs, dir })
          return { stdout: tags.map(t => `${t}\n`).join(''), stderr: '', exitCode: 0 }
        }
        await git.tag({ fs: ohosFs, dir, ref: positional[0], object: positional[1] })
        return { stdout: '', stderr: '', exitCode: 0 }
      }
      case 'update-ref': {
        const dir = await resolveRepoRoot(effectiveCwd)
        if (!dir) return { stdout: '', stderr: 'fatal: not a git repository\n', exitCode: 128 }
        if (rest.includes('-d')) {
          const target = rest.filter(a => !a.startsWith('-'))[0]
          if (target) await git.deleteRef({ fs: ohosFs, dir, ref: target })
        } else {
          const positional = rest.filter(a => !a.startsWith('-'))
          if (positional.length >= 2) {
            await git.writeRef({ fs: ohosFs, dir, ref: positional[0], value: positional[1], force: true })
          }
        }
        return { stdout: '', stderr: '', exitCode: 0 }
      }
      case 'stash': {
        const dir = await resolveRepoRoot(effectiveCwd)
        if (!dir) return { stdout: '', stderr: 'fatal: not a git repository\n', exitCode: 128 }
        const sub = rest[0]
        if (!sub || sub === 'push' || sub === 'create') {
          await git.stash({ fs: ohosFs, dir, op: 'push' })
        } else if (sub === 'pop') {
          await git.stash({ fs: ohosFs, dir, op: 'pop' })
        } else if (sub === 'apply') {
          await git.stash({ fs: ohosFs, dir, op: 'apply' })
        } else if (sub === 'drop') {
          await git.stash({ fs: ohosFs, dir, op: 'drop' })
        }
        return { stdout: '', stderr: '', exitCode: 0 }
      }
      case 'worktree':
        return await handleWorktree(rest, effectiveCwd)
      case 'submodule':
      case 'lfs':
      case 'gc':
      case 'prune':
      case 'repack':
      case 'credential':
      case 'check-ignore':
        return { stdout: encodeResultStdout('', options?.encoding), stderr: '', exitCode: cmd === 'check-ignore' ? 1 : 0 }
      default:
        return {
          stdout: encodeResultStdout('', options?.encoding),
          stderr: `git: '${cmd || ''}' is not supported on HarmonyOS pure-JS Git engine\n`,
          exitCode: 1
        }
    }
  } catch (err) {
    const mapped = mapGitError(err)
    return {
      stdout: encodeResultStdout('', options?.encoding),
      stderr: mapped.stderr,
      exitCode: mapped.exitCode
    }
  }
}

export const registerOhosGitEngine = (): void => {
  if (gitEngineRegistered) return
  gitEngineRegistered = true

  ipcMain.handle(
    'mt::ohos-git::exec',
    async (_event, payload: { args: string[]; cwd: string; options?: OhosGitExecOptions }) => {
      return execOhosGit(payload.args || [], payload.cwd || os.homedir(), payload.options)
    }
  )
}
