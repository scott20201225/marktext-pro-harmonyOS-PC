import { Buffer } from 'buffer'
import { EventEmitter } from 'events'
import {
  BridgeResult,
  decodeIpcBufferOrString,
  encodeDataForIpc,
  invokeIpc,
  sendSyncIpc,
  unwrapBridgeResult
} from './nodeBridgeClient'

interface RawStats {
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

interface RawDirent {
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

export const constants = {
  F_OK: 0,
  R_OK: 4,
  W_OK: 2,
  X_OK: 1
}

export const hydrateStats = (raw: RawStats) => ({
  ...raw,
  atime: new Date(raw.atimeMs),
  mtime: new Date(raw.mtimeMs),
  ctime: new Date(raw.ctimeMs),
  birthtime: new Date(raw.birthtimeMs),
  isFile: () => raw.isFile,
  isDirectory: () => raw.isDirectory,
  isSymbolicLink: () => raw.isSymbolicLink,
  isBlockDevice: () => raw.isBlockDevice,
  isCharacterDevice: () => raw.isCharacterDevice,
  isFIFO: () => raw.isFIFO,
  isSocket: () => raw.isSocket
})

export const hydrateDirent = (raw: RawDirent) => ({
  name: raw.name,
  parentPath: raw.parentPath,
  path: raw.path,
  isFile: () => raw.isFile,
  isDirectory: () => raw.isDirectory,
  isSymbolicLink: () => raw.isSymbolicLink,
  isBlockDevice: () => raw.isBlockDevice,
  isCharacterDevice: () => raw.isCharacterDevice,
  isFIFO: () => raw.isFIFO,
  isSocket: () => raw.isSocket
})

const callSync = <T>(op: string, ...args: unknown[]): T => {
  const res = sendSyncIpc<BridgeResult<T>>('mt::ohos-fs::sync', { op, args })
  return unwrapBridgeResult(res)
}

export const callAsync = async <T>(op: string, ...args: unknown[]): Promise<T> => {
  const res = await invokeIpc<BridgeResult<T>>('mt::ohos-fs::async', { op, args })
  return unwrapBridgeResult(res)
}

export const existsSync = (p: string): boolean => {
  try {
    return callSync<boolean>('existsSync', p)
  } catch {
    return false
  }
}

export const readFileSync = (p: string, opts?: unknown): string | Buffer => {
  const val = callSync<unknown>('readFileSync', p, opts)
  return decodeIpcBufferOrString(val)
}

export const writeFileSync = (p: string, data: string | Uint8Array | Buffer, opts?: unknown): void => {
  callSync('writeFileSync', p, encodeDataForIpc(data), opts)
}

export const appendFileSync = (p: string, data: string | Uint8Array | Buffer, opts?: unknown): void => {
  callSync('appendFileSync', p, encodeDataForIpc(data), opts)
}

export const mkdirSync = (p: string, opts?: unknown) => callSync('mkdirSync', p, opts)
export const statSync = (p: string, opts?: unknown) => hydrateStats(callSync<RawStats>('statSync', p, opts))
export const lstatSync = (p: string, opts?: unknown) => hydrateStats(callSync<RawStats>('lstatSync', p, opts))
export const realpathSync = (p: string): string => callSync<string>('realpathSync', p)
export const unlinkSync = (p: string): void => {
  callSync('unlinkSync', p)
}
export const rmdirSync = (p: string, opts?: unknown): void => {
  callSync('rmdirSync', p, opts)
}
export const rmSync = (p: string, opts?: unknown): void => {
  callSync('rmSync', p, opts)
}
export const renameSync = (oldPath: string, newPath: string): void => {
  callSync('renameSync', oldPath, newPath)
}
export const copyFileSync = (src: string, dest: string, flags?: number): void => {
  callSync('copyFileSync', src, dest, flags)
}
export const chmodSync = (p: string, mode: number | string): void => {
  callSync('chmodSync', p, mode)
}
export const accessSync = (p: string, mode?: number): void => {
  callSync('accessSync', p, mode)
}
export const readlinkSync = (p: string): string => callSync<string>('readlinkSync', p)
export const symlinkSync = (target: string, p: string, type?: string): void => {
  callSync('symlinkSync', target, p, type)
}

export const readdirSync = (p: string, opts?: { withFileTypes?: boolean; encoding?: string } | string) => {
  const res = callSync<unknown[]>('readdirSync', p, opts)
  if (typeof opts === 'object' && opts !== null && opts.withFileTypes) {
    return (res as RawDirent[]).map(hydrateDirent)
  }
  return res as string[]
}

export const createReadStream = (p: string, opts?: { start?: number; end?: number; encoding?: BufferEncoding }) => {
  const emitter = new EventEmitter() as EventEmitter & {
    destroy: () => void
    close: () => void
    pause: () => void
    resume: () => void
  }
  let destroyed = false
  emitter.destroy = () => {
    destroyed = true
  }
  emitter.close = () => {
    destroyed = true
  }
  emitter.pause = () => undefined
  emitter.resume = () => undefined

  setTimeout(() => {
    if (destroyed) return
    const run = async () => {
      try {
        const raw =
          opts?.start !== undefined || opts?.end !== undefined
            ? await callAsync<unknown>('readFileSlice', p, opts?.start ?? 0, opts?.end ?? null)
            : await callAsync<unknown>('readFile', p)
        if (destroyed) return
        const decoded = decodeIpcBufferOrString(raw)
        const buf = Buffer.isBuffer(decoded) ? decoded : Buffer.from(decoded)
        const out = opts?.encoding ? buf.toString(opts.encoding) : buf
        if (out.length > 0) {
          emitter.emit('data', out)
        }
        emitter.emit('end')
        emitter.emit('close')
      } catch (err) {
        if (!destroyed) emitter.emit('error', err)
      }
    }
    void run()
  }, 0)

  return emitter
}

export const createWriteStream = () => {
  const emitter = new EventEmitter()
  return Object.assign(emitter, {
    write: () => true,
    end: () => emitter.emit('finish'),
    close: () => emitter.emit('close'),
    destroy: () => undefined
  })
}

export const promises = {
  constants,
  readFile: async (p: string, opts?: unknown): Promise<string | Buffer> => {
    const val = await callAsync<unknown>('readFile', p, opts)
    return decodeIpcBufferOrString(val)
  },
  writeFile: async (p: string, data: string | Uint8Array | Buffer, opts?: unknown): Promise<void> => {
    await callAsync('writeFile', p, encodeDataForIpc(data), opts)
  },
  appendFile: async (p: string, data: string | Uint8Array | Buffer, opts?: unknown): Promise<void> => {
    await callAsync('appendFile', p, encodeDataForIpc(data), opts)
  },
  mkdir: (p: string, opts?: unknown) => callAsync('mkdir', p, opts),
  readdir: async (p: string, opts?: { withFileTypes?: boolean } | string) => {
    const res = await callAsync<unknown[]>('readdir', p, opts)
    if (typeof opts === 'object' && opts !== null && opts.withFileTypes) {
      return (res as RawDirent[]).map(hydrateDirent)
    }
    return res as string[]
  },
  stat: async (p: string, opts?: unknown) => hydrateStats(await callAsync<RawStats>('stat', p, opts)),
  lstat: async (p: string, opts?: unknown) => hydrateStats(await callAsync<RawStats>('lstat', p, opts)),
  realpath: (p: string): Promise<string> => callAsync<string>('realpath', p),
  unlink: (p: string): Promise<void> => callAsync('unlink', p),
  rmdir: (p: string, opts?: unknown): Promise<void> => callAsync('rmdir', p, opts),
  rm: (p: string, opts?: unknown): Promise<void> => callAsync('rm', p, opts),
  rename: (oldPath: string, newPath: string): Promise<void> => callAsync('rename', oldPath, newPath),
  copyFile: (src: string, dest: string, flags?: number): Promise<void> => callAsync('copyFile', src, dest, flags),
  cp: (src: string, dest: string, opts?: unknown): Promise<void> => callAsync('cp', src, dest, opts),
  mkdtemp: (prefix: string): Promise<string> => callAsync<string>('mkdtemp', prefix),
  chmod: (p: string, mode: number | string): Promise<void> => callAsync('chmod', p, mode),
  access: (p: string, mode?: number): Promise<void> => callAsync('access', p, mode),
  readlink: (p: string): Promise<string> => callAsync<string>('readlink', p),
  symlink: (target: string, p: string, type?: string): Promise<void> => callAsync('symlink', target, p, type),
  open: async (p: string, flags?: string | number, mode?: number) => {
    const fd = await callAsync<number>('open', p, flags, mode)
    return {
      read: async (buffer: Buffer, offset = 0, length = buffer.length, position: number | null = null) => {
        const res = await callAsync<{ bytesRead: number; buffer: unknown }>('handleRead', fd, length, position)
        const decoded = decodeIpcBufferOrString(res.buffer)
        const srcBuf = Buffer.isBuffer(decoded) ? decoded : Buffer.from(decoded)
        srcBuf.copy(buffer, offset, 0, res.bytesRead)
        return { bytesRead: res.bytesRead, buffer }
      },
      close: async () => {
        await callAsync('handleClose', fd)
      }
    }
  }
}

export const readFile = (
  p: string,
  optsOrCb: unknown,
  maybeCb?: (err: NodeJS.ErrnoException | null, data?: string | Buffer) => void
): void => {
  const cb = typeof optsOrCb === 'function' ? (optsOrCb as typeof maybeCb) : maybeCb
  const opts = typeof optsOrCb === 'function' ? undefined : optsOrCb
  void promises.readFile(p, opts).then(
    data => cb?.(null, data),
    err => cb?.(err as NodeJS.ErrnoException)
  )
}

export const writeFile = (
  p: string,
  data: string | Uint8Array | Buffer,
  optsOrCb: unknown,
  maybeCb?: (err: NodeJS.ErrnoException | null) => void
): void => {
  const cb = typeof optsOrCb === 'function' ? (optsOrCb as typeof maybeCb) : maybeCb
  const opts = typeof optsOrCb === 'function' ? undefined : optsOrCb
  void promises.writeFile(p, data, opts).then(
    () => cb?.(null),
    err => cb?.(err as NodeJS.ErrnoException)
  )
}

export const unlink = (p: string, cb?: (err: NodeJS.ErrnoException | null) => void): void => {
  void promises.unlink(p).then(
    () => cb?.(null),
    err => cb?.(err as NodeJS.ErrnoException)
  )
}

export const rmdir = (
  p: string,
  optsOrCb?: unknown,
  maybeCb?: (err: NodeJS.ErrnoException | null) => void
): void => {
  const cb = typeof optsOrCb === 'function' ? (optsOrCb as typeof maybeCb) : maybeCb
  const opts = typeof optsOrCb === 'function' ? undefined : optsOrCb
  void promises.rmdir(p, opts).then(
    () => cb?.(null),
    err => cb?.(err as NodeJS.ErrnoException)
  )
}

export const mkdir = (
  p: string,
  optsOrCb?: unknown,
  maybeCb?: (err: NodeJS.ErrnoException | null) => void
): void => {
  const cb = typeof optsOrCb === 'function' ? (optsOrCb as typeof maybeCb) : maybeCb
  const opts = typeof optsOrCb === 'function' ? undefined : optsOrCb
  void promises.mkdir(p, opts).then(
    () => cb?.(null),
    err => cb?.(err as NodeJS.ErrnoException)
  )
}

export const stat = (
  p: string,
  optsOrCb: unknown,
  maybeCb?: (err: NodeJS.ErrnoException | null, st?: ReturnType<typeof hydrateStats>) => void
): void => {
  const cb = typeof optsOrCb === 'function' ? (optsOrCb as typeof maybeCb) : maybeCb
  const opts = typeof optsOrCb === 'function' ? undefined : optsOrCb
  void promises.stat(p, opts).then(
    st => cb?.(null, st),
    err => cb?.(err as NodeJS.ErrnoException)
  )
}

export const lstat = (
  p: string,
  optsOrCb: unknown,
  maybeCb?: (err: NodeJS.ErrnoException | null, st?: ReturnType<typeof hydrateStats>) => void
): void => {
  const cb = typeof optsOrCb === 'function' ? (optsOrCb as typeof maybeCb) : maybeCb
  const opts = typeof optsOrCb === 'function' ? undefined : optsOrCb
  void promises.lstat(p, opts).then(
    st => cb?.(null, st),
    err => cb?.(err as NodeJS.ErrnoException)
  )
}

export const readdir = (
  p: string,
  optsOrCb: unknown,
  maybeCb?: (err: NodeJS.ErrnoException | null, files?: unknown[]) => void
): void => {
  const cb = typeof optsOrCb === 'function' ? (optsOrCb as typeof maybeCb) : maybeCb
  const opts = typeof optsOrCb === 'function' ? undefined : optsOrCb
  void promises.readdir(p, opts as never).then(
    files => cb?.(null, files),
    err => cb?.(err as NodeJS.ErrnoException)
  )
}

export const rename = (
  oldPath: string,
  newPath: string,
  cb?: (err: NodeJS.ErrnoException | null) => void
): void => {
  void promises.rename(oldPath, newPath).then(
    () => cb?.(null),
    err => cb?.(err as NodeJS.ErrnoException)
  )
}

export const watch = (
  _p: string,
  optsOrListener?: unknown,
  maybeListener?: (eventType: string, filename: string | null) => void
) => {
  const listener = typeof optsOrListener === 'function' ? optsOrListener : maybeListener
  const watcher = Object.assign(new EventEmitter(), {
    close: () => {
      watcher.removeAllListeners()
    },
    ref: () => watcher,
    unref: () => watcher
  })
  if (typeof listener === 'function') {
    watcher.on('change', listener as (...args: unknown[]) => void)
  }
  return watcher
}

export default {
  constants,
  existsSync,
  readFile,
  writeFile,
  unlink,
  rmdir,
  mkdir,
  stat,
  lstat,
  readdir,
  rename,
  watch,
  readFileSync,
  writeFileSync,
  appendFileSync,
  mkdirSync,
  statSync,
  lstatSync,
  realpathSync,
  unlinkSync,
  rmdirSync,
  rmSync,
  renameSync,
  copyFileSync,
  chmodSync,
  accessSync,
  readlinkSync,
  symlinkSync,
  readdirSync,
  createReadStream,
  createWriteStream,
  promises
}
