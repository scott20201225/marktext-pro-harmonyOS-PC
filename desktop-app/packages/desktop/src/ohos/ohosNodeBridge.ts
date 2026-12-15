import { app, ipcMain } from 'electron'
import * as fs from 'fs'
import * as fsPromises from 'fs/promises'
import * as os from 'os'
import * as path from 'path'
import * as crypto from 'crypto'

export interface OhosCredentialEntry {
  service: string
  account: string
  password: string
}

export interface OhosOsInfo {
  homedir: string
  tmpdir: string
  platform: string
  arch: string
  release: string
  hostname: string
  type: string
  userData: string
  resourcesPath: string
  appPath: string
  env: Record<string, string | undefined>
}

interface SerializedBuffer {
  __ohosBufferBase64: string
}

interface SerializedStats {
  dev: number
  ino: number
  mode: number
  nlink: number
  uid: number
  gid: number
  rdev: number
  size: number
  blksize: number
  blocks: number
  atimeMs: number
  mtimeMs: number
  ctimeMs: number
  birthtimeMs: number
  isFile: boolean
  isDirectory: boolean
  isSymbolicLink: boolean
  isBlockDevice: boolean
  isCharacterDevice: boolean
  isFIFO: boolean
  isSocket: boolean
}

interface SerializedDirent {
  name: string
  parentPath: string
  path: string
  isFile: boolean
  isDirectory: boolean
  isSymbolicLink: boolean
  isBlockDevice: boolean
  isCharacterDevice: boolean
  isFIFO: boolean
  isSocket: boolean
}

interface OpenFdEntry {
  handle: fsPromises.FileHandle
}

let bridgeRegistered = false
let nextFd = 1000
const openHandles = new Map<number, OpenFdEntry>()

const serializeError = (err: unknown): { message: string; code?: string; errno?: number } => {
  if (err && typeof err === 'object') {
    const e = err as NodeJS.ErrnoException
    return {
      message: e.message || String(err),
      code: e.code,
      errno: e.errno
    }
  }
  return { message: String(err) }
}

const isSerializedBuffer = (val: unknown): val is SerializedBuffer => {
  return Boolean(
    val &&
      typeof val === 'object' &&
      typeof (val as SerializedBuffer).__ohosBufferBase64 === 'string'
  )
}

const decodeDataArg = (data: unknown): string | Buffer => {
  if (isSerializedBuffer(data)) {
    return Buffer.from(data.__ohosBufferBase64, 'base64')
  }
  if (typeof data === 'string') return data
  if (data instanceof Uint8Array) return Buffer.from(data)
  return String(data ?? '')
}

const serializeStats = (s: fs.Stats): SerializedStats => ({
  dev: s.dev,
  ino: s.ino,
  mode: s.mode,
  nlink: s.nlink,
  uid: s.uid,
  gid: s.gid,
  rdev: s.rdev,
  size: s.size,
  blksize: s.blksize,
  blocks: s.blocks,
  atimeMs: s.atimeMs,
  mtimeMs: s.mtimeMs,
  ctimeMs: s.ctimeMs,
  birthtimeMs: s.birthtimeMs,
  isFile: s.isFile(),
  isDirectory: s.isDirectory(),
  isSymbolicLink: s.isSymbolicLink(),
  isBlockDevice: s.isBlockDevice(),
  isCharacterDevice: s.isCharacterDevice(),
  isFIFO: s.isFIFO(),
  isSocket: s.isSocket()
})

const serializeDirent = (d: fs.Dirent, parentDir: string): SerializedDirent => ({
  name: d.name,
  parentPath: parentDir,
  path: parentDir,
  isFile: d.isFile(),
  isDirectory: d.isDirectory(),
  isSymbolicLink: d.isSymbolicLink(),
  isBlockDevice: d.isBlockDevice(),
  isCharacterDevice: d.isCharacterDevice(),
  isFIFO: d.isFIFO(),
  isSocket: d.isSocket()
})

const serializeBufferOrString = (res: string | Buffer): string | SerializedBuffer => {
  if (typeof res === 'string') return res
  return { __ohosBufferBase64: res.toString('base64') }
}

const getCredentialsFilePath = (): string => {
  return path.join(app.getPath('userData'), 'github-credentials.json')
}

const readCredentialsMap = (): Record<string, Record<string, string>> => {
  const filePath = getCredentialsFilePath()
  try {
    if (!fs.existsSync(filePath)) return {}
    const raw = fs.readFileSync(filePath, 'utf8')
    const parsed = JSON.parse(raw) as Record<string, Record<string, string>>
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

const writeCredentialsMap = (map: Record<string, Record<string, string>>): void => {
  const filePath = getCredentialsFilePath()
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, JSON.stringify(map, null, 2), { encoding: 'utf8', mode: 0o600 })
}

export const getOhosCredential = (service: string, account: string): string | null => {
  const map = readCredentialsMap()
  const encoded = map[service]?.[account]
  if (typeof encoded !== 'string') return null
  try {
    return Buffer.from(encoded, 'base64').toString('utf8')
  } catch {
    return null
  }
}

export const setOhosCredential = (service: string, account: string, password: string): void => {
  const map = readCredentialsMap()
  if (!map[service]) map[service] = {}
  map[service][account] = Buffer.from(password, 'utf8').toString('base64')
  writeCredentialsMap(map)
}

export const deleteOhosCredential = (service: string, account: string): boolean => {
  const map = readCredentialsMap()
  if (!map[service] || !(account in map[service])) return false
  delete map[service][account]
  if (Object.keys(map[service]).length === 0) {
    delete map[service]
  }
  writeCredentialsMap(map)
  return true
}

export const listOhosCredentials = (): OhosCredentialEntry[] => {
  const map = readCredentialsMap()
  const entries: OhosCredentialEntry[] = []
  for (const [service, accounts] of Object.entries(map)) {
    if (!accounts || typeof accounts !== 'object') continue
    for (const [account, encoded] of Object.entries(accounts)) {
      if (typeof encoded !== 'string') continue
      try {
        entries.push({
          service,
          account,
          password: Buffer.from(encoded, 'base64').toString('utf8')
        })
      } catch {
        // ignore malformed record
      }
    }
  }
  return entries
}

/**
 * Provides HarmonyOS Documents FUSE-safe filesystem primitives: if rename() fails
 * with EACCES/EPERM/EXDEV across FUSE mounts, falls back to copyFile + unlink.
 */
export const safeRenameSync = (oldPath: string, newPath: string): void => {
  try {
    fs.renameSync(oldPath, newPath)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    if (code === 'EACCES' || code === 'EPERM' || code === 'EXDEV') {
      const data = fs.readFileSync(oldPath)
      fs.writeFileSync(newPath, data)
      try {
        fs.unlinkSync(oldPath)
      } catch {
        // best-effort cleanup
      }
      return
    }
    throw err
  }
}

export const safeRenameAsync = async (oldPath: string, newPath: string): Promise<void> => {
  try {
    await fsPromises.rename(oldPath, newPath)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    if (code === 'EACCES' || code === 'EPERM' || code === 'EXDEV') {
      const data = await fsPromises.readFile(oldPath)
      await fsPromises.writeFile(newPath, data)
      await fsPromises.unlink(oldPath).catch(() => undefined)
      return
    }
    throw err
  }
}

const runSyncFsOp = (op: string, args: unknown[]): unknown => {
  switch (op) {
    case 'existsSync':
      return fs.existsSync(String(args[0]))
    case 'readFileSync': {
      const filePath = String(args[0])
      const opts = args[1] as fs.EncodingOption | { encoding?: BufferEncoding | null; flag?: string } | undefined
      const res = fs.readFileSync(filePath, opts as never)
      return serializeBufferOrString(res as string | Buffer)
    }
    case 'writeFileSync': {
      const filePath = String(args[0])
      const data = decodeDataArg(args[1])
      const opts = args[2] as fs.WriteFileOptions | undefined
      fs.writeFileSync(filePath, data, opts)
      return undefined
    }
    case 'appendFileSync': {
      fs.appendFileSync(String(args[0]), decodeDataArg(args[1]), args[2] as fs.WriteFileOptions | undefined)
      return undefined
    }
    case 'mkdirSync':
      return fs.mkdirSync(String(args[0]), args[1] as fs.MakeDirectoryOptions | undefined)
    case 'readdirSync': {
      const dirPath = String(args[0])
      const opts = args[1] as { withFileTypes?: boolean; encoding?: BufferEncoding } | BufferEncoding | undefined
      const withFileTypes = typeof opts === 'object' && opts !== null && Boolean(opts.withFileTypes)
      if (withFileTypes) {
        const list = fs.readdirSync(dirPath, { withFileTypes: true })
        return list.map(entry => serializeDirent(entry, dirPath))
      }
      return fs.readdirSync(dirPath, opts as never)
    }
    case 'statSync':
      return serializeStats(fs.statSync(String(args[0]), args[1] as fs.StatSyncOptions | undefined))
    case 'lstatSync':
      return serializeStats(fs.lstatSync(String(args[0]), args[1] as fs.StatSyncOptions | undefined))
    case 'realpathSync':
      return fs.realpathSync(String(args[0]))
    case 'unlinkSync':
      fs.unlinkSync(String(args[0]))
      return undefined
    case 'rmdirSync':
      fs.rmdirSync(String(args[0]), args[1] as fs.RmDirOptions | undefined)
      return undefined
    case 'rmSync':
      fs.rmSync(String(args[0]), args[1] as fs.RmOptions | undefined)
      return undefined
    case 'renameSync':
      safeRenameSync(String(args[0]), String(args[1]))
      return undefined
    case 'copyFileSync':
      fs.copyFileSync(String(args[0]), String(args[1]), args[2] as number | undefined)
      return undefined
    case 'chmodSync':
      fs.chmodSync(String(args[0]), args[1] as fs.Mode)
      return undefined
    case 'accessSync':
      fs.accessSync(String(args[0]), args[1] as number | undefined)
      return undefined
    case 'readlinkSync':
      return fs.readlinkSync(String(args[0]))
    case 'symlinkSync':
      fs.symlinkSync(String(args[0]), String(args[1]), args[2] as fs.symlink.Type | undefined)
      return undefined
    default:
      throw new Error(`Unsupported sync fs op: ${op}`)
  }
}

const runAsyncFsOp = async (op: string, args: unknown[]): Promise<unknown> => {
  switch (op) {
    case 'readFile': {
      const res = await fsPromises.readFile(String(args[0]), args[1] as never)
      return serializeBufferOrString(res as string | Buffer)
    }
    case 'writeFile': {
      await fsPromises.writeFile(
        String(args[0]),
        decodeDataArg(args[1]),
        args[2] as Parameters<typeof fsPromises.writeFile>[2]
      )
      return undefined
    }
    case 'appendFile': {
      await fsPromises.appendFile(
        String(args[0]),
        decodeDataArg(args[1]),
        args[2] as Parameters<typeof fsPromises.appendFile>[2]
      )
      return undefined
    }
    case 'mkdir':
      return fsPromises.mkdir(String(args[0]), args[1] as fs.MakeDirectoryOptions | undefined)
    case 'readdir': {
      const dirPath = String(args[0])
      const opts = args[1] as { withFileTypes?: boolean; encoding?: BufferEncoding } | BufferEncoding | undefined
      const withFileTypes = typeof opts === 'object' && opts !== null && Boolean(opts.withFileTypes)
      if (withFileTypes) {
        const list = await fsPromises.readdir(dirPath, { withFileTypes: true })
        return list.map(entry => serializeDirent(entry, dirPath))
      }
      return fsPromises.readdir(dirPath, opts as never)
    }
    case 'stat':
      return serializeStats(await fsPromises.stat(String(args[0]), args[1] as never))
    case 'lstat':
      return serializeStats(await fsPromises.lstat(String(args[0]), args[1] as never))
    case 'realpath':
      return fsPromises.realpath(String(args[0]))
    case 'unlink':
      await fsPromises.unlink(String(args[0]))
      return undefined
    case 'rmdir':
      await fsPromises.rmdir(String(args[0]), args[1] as fs.RmDirOptions | undefined)
      return undefined
    case 'rm':
      await fsPromises.rm(String(args[0]), args[1] as fs.RmOptions | undefined)
      return undefined
    case 'rename':
      await safeRenameAsync(String(args[0]), String(args[1]))
      return undefined
    case 'copyFile':
      await fsPromises.copyFile(String(args[0]), String(args[1]), args[2] as number | undefined)
      return undefined
    case 'cp':
      await fsPromises.cp(String(args[0]), String(args[1]), args[2] as fs.CopyOptions | undefined)
      return undefined
    case 'mkdtemp':
      return fsPromises.mkdtemp(String(args[0]))
    case 'chmod':
      await fsPromises.chmod(String(args[0]), args[1] as fs.Mode)
      return undefined
    case 'access':
      await fsPromises.access(String(args[0]), args[1] as number | undefined)
      return undefined
    case 'readlink':
      return fsPromises.readlink(String(args[0]))
    case 'symlink':
      await fsPromises.symlink(String(args[0]), String(args[1]), args[2] as fs.symlink.Type | undefined)
      return undefined
    case 'open': {
      const handle = await fsPromises.open(
        String(args[0]),
        (args[1] as fs.OpenMode | undefined) ?? 'r',
        args[2] as fs.Mode | undefined
      )
      const fd = nextFd++
      openHandles.set(fd, { handle })
      return fd
    }
    case 'handleRead': {
      const fd = Number(args[0])
      const length = Number(args[1] ?? 0)
      const position = args[2] == null ? null : Number(args[2])
      const entry = openHandles.get(fd)
      if (!entry) throw new Error(`Bad file descriptor: ${fd}`)
      const buf = Buffer.alloc(Math.max(0, length))
      const res = await entry.handle.read(buf, 0, length, position)
      return {
        bytesRead: res.bytesRead,
        buffer: serializeBufferOrString(buf.subarray(0, res.bytesRead))
      }
    }
    case 'handleClose': {
      const fd = Number(args[0])
      const entry = openHandles.get(fd)
      if (entry) {
        openHandles.delete(fd)
        await entry.handle.close()
      }
      return undefined
    }
    case 'readFileSlice': {
      const filePath = String(args[0])
      const start = Math.max(0, Number(args[1] ?? 0))
      const end = args[2] == null ? undefined : Number(args[2])
      const fh = await fsPromises.open(filePath, 'r')
      try {
        const st = await fh.stat()
        const limitEnd = end != null ? Math.min(st.size - 1, end) : st.size - 1
        if (limitEnd < start || st.size === 0) {
          return serializeBufferOrString(Buffer.alloc(0))
        }
        const len = limitEnd - start + 1
        const buf = Buffer.alloc(len)
        const { bytesRead } = await fh.read(buf, 0, len, start)
        return serializeBufferOrString(buf.subarray(0, bytesRead))
      } finally {
        await fh.close()
      }
    }
    default:
      throw new Error(`Unsupported async fs op: ${op}`)
  }
}

export const registerOhosNodeBridge = (): void => {
  if (bridgeRegistered) return
  bridgeRegistered = true

  ipcMain.on('mt::ohos-os::info', (event) => {
    const info: OhosOsInfo = {
      homedir: os.homedir(),
      tmpdir: os.tmpdir(),
      // Expose 'linux' inside the GitHub Desktop webview so POSIX paths apply
      // without macOS-specific Objective-C / keychain native hooks.
      platform: 'linux',
      arch: process.arch,
      release: os.release(),
      hostname: os.hostname(),
      type: os.type(),
      userData: app.getPath('userData'),
      resourcesPath: process.resourcesPath || '',
      appPath: app.getAppPath(),
      env: {
        HOME: os.homedir(),
        TMPDIR: os.tmpdir(),
        USER: process.env.USER || 'currentUser',
        PATH: process.env.PATH || '',
        LANG: process.env.LANG || 'en_US.UTF-8',
        LOCAL_GIT_DIRECTORY: process.env.LOCAL_GIT_DIRECTORY,
        MARKTEXTPRO_GITHUB_DESKTOP_GIT_DIR: process.env.MARKTEXTPRO_GITHUB_DESKTOP_GIT_DIR
      }
    }
    event.returnValue = info
  })

  ipcMain.on('mt::ohos-fs::sync', (event, payload: { op: string; args?: unknown[] }) => {
    try {
      const value = runSyncFsOp(payload.op, payload.args || [])
      event.returnValue = { ok: true, value }
    } catch (err) {
      event.returnValue = { ok: false, error: serializeError(err) }
    }
  })

  ipcMain.handle('mt::ohos-fs::async', async (_event, payload: { op: string; args?: unknown[] }) => {
    try {
      const value = await runAsyncFsOp(payload.op, payload.args || [])
      return { ok: true, value }
    } catch (err) {
      return { ok: false, error: serializeError(err) }
    }
  })

  ipcMain.on('mt::ohos-crypto::random-bytes', (event, size: number) => {
    event.returnValue = crypto.randomBytes(Math.max(0, Number(size) || 0)).toString('base64')
  })

  ipcMain.on(
    'mt::ohos-crypto::hash',
    (
      event,
      payload: {
        algorithm: string
        chunks: Array<{ __ohosBufferBase64?: string } | string>
        encoding?: crypto.BinaryToTextEncoding | null
      }
    ) => {
      try {
        const hash = crypto.createHash(payload.algorithm)
        for (const chunk of payload.chunks || []) {
          hash.update(decodeDataArg(chunk))
        }
        const digest = payload.encoding ? hash.digest(payload.encoding) : serializeBufferOrString(hash.digest())
        event.returnValue = { ok: true, value: digest }
      } catch (err) {
        event.returnValue = { ok: false, error: serializeError(err) }
      }
    }
  )
}
