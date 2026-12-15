import { Buffer } from 'buffer'
import { EventEmitter } from 'events'
import * as errorsMod from '../../../node_modules/dugite/build/lib/errors.js'
import * as parseErrorMod from '../../../node_modules/dugite/build/lib/parse-error.js'
import * as parseBadConfigMod from '../../../node_modules/dugite/build/lib/parse-bad-config-value-error-info.js'
import { decodeIpcBufferOrString, encodeDataForIpc, getFrameElectron, invokeIpc } from './nodeBridgeClient'

export const GitError = errorsMod.GitError
export const ExecError = errorsMod.ExecError
export const parseError = parseErrorMod.parseError
export const parseBadConfigValueErrorInfo = parseBadConfigMod.parseBadConfigValueErrorInfo

export type GitError = (typeof errorsMod.GitError)[keyof typeof errorsMod.GitError]

export interface IGitExecutionOptions {
  env?: Record<string, string | undefined>
  stdin?: string | Buffer
  stdinEncoding?: BufferEncoding
  encoding?: BufferEncoding | 'buffer'
  maxBuffer?: number
  processCallback?: (proc: unknown) => void
  signal?: AbortSignal
  killSignal?: string
}

let opSeq = 1
const progressListeners = new Map<string, (phase: string, loaded: number, total: number) => void>()
let progressHookInstalled = false

const ensureProgressHook = (): void => {
  if (progressHookInstalled) return
  progressHookInstalled = true
  try {
    getFrameElectron().ipcRenderer.on(
      'mt::ohos-git::progress',
      (_event: unknown, payload: { operationId?: string; phase?: string; loaded?: number; total?: number }) => {
        if (!payload?.operationId) return
        const cb = progressListeners.get(payload.operationId)
        if (cb) {
          cb(payload.phase || 'Receiving objects', Number(payload.loaded || 0), Number(payload.total || 0))
        }
      }
    )
  } catch {
    // bridge unavailable during build/test
  }
}

export const resolveEmbeddedGitDir = (): string => '/ohos/pure-js-git'
export const resolveGitDir = resolveEmbeddedGitDir
export const resolveGitExecPath = (gitDir = resolveEmbeddedGitDir()): string => `${gitDir}/libexec/git-core`
export const resolveGitBinary = (gitDir = resolveEmbeddedGitDir()): string => `${gitDir}/bin/git`

export async function exec(
  args: string[],
  path: string,
  options?: IGitExecutionOptions
): Promise<{ stdout: string | Buffer; stderr: string | Buffer; exitCode: number }> {
  const operationId = options?.processCallback ? `git-op-${opSeq++}` : undefined
  const wantsBuffer = options?.encoding === 'buffer'

  let mockProc: (EventEmitter & {
    stdout: EventEmitter
    stderr: EventEmitter
    stdin: { write: () => boolean; end: () => void }
    kill: () => boolean
    pid: number
  }) | null = null

  if (options?.processCallback && operationId) {
    ensureProgressHook()
    const stdoutEmitter = new EventEmitter()
    const stderrEmitter = new EventEmitter()
    mockProc = Object.assign(new EventEmitter(), {
      stdout: stdoutEmitter,
      stderr: stderrEmitter,
      stdin: { write: () => true, end: () => undefined },
      kill: () => true,
      pid: opSeq
    })
    progressListeners.set(operationId, (phase, loaded, total) => {
      const pct = total > 0 ? Math.min(100, Math.floor((loaded / total) * 100)) : 0
      const line =
        total > 0
          ? `${phase}: ${String(pct).padStart(3, ' ')}% (${loaded}/${total})\r`
          : `${phase}: ${loaded}\r`
      stderrEmitter.emit('data', Buffer.from(line, 'utf8'))
    })
    try {
      options.processCallback(mockProc)
    } catch {
      // ignore processCallback consumer error
    }
  }

  try {
    const raw = await invokeIpc<{ stdout: unknown; stderr: string; exitCode: number }>('mt::ohos-git::exec', {
      args,
      cwd: path,
      options: {
        env: options?.env,
        stdin: options?.stdin !== undefined ? encodeDataForIpc(options.stdin as string | Buffer) : undefined,
        encoding: wantsBuffer ? 'buffer' : 'utf8',
        operationId
      }
    })

    const decodedOut = decodeIpcBufferOrString(raw?.stdout ?? '')
    const stdout = wantsBuffer
      ? Buffer.isBuffer(decodedOut)
        ? decodedOut
        : Buffer.from(String(decodedOut), 'utf8')
      : Buffer.isBuffer(decodedOut)
        ? decodedOut.toString('utf8')
        : String(decodedOut ?? '')
    const stderr = wantsBuffer ? Buffer.from(raw?.stderr || '', 'utf8') : String(raw?.stderr || '')

    if (mockProc) {
      mockProc.emit('close', raw?.exitCode ?? 0, null)
    }

    return {
      stdout,
      stderr,
      exitCode: Number(raw?.exitCode ?? 0)
    }
  } finally {
    if (operationId) progressListeners.delete(operationId)
  }
}

export function spawn(args: string[], path: string, options?: IGitExecutionOptions) {
  const proc = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    stdin: {
      chunks: [] as Buffer[],
      write(chunk: string | Uint8Array) {
        this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
        return true
      },
      end() {
        const stdinBuf = Buffer.concat(this.chunks)
        void exec(args, path, { ...options, stdin: stdinBuf }).then(
          res => {
            if (res.stdout) proc.stdout.emit('data', Buffer.isBuffer(res.stdout) ? res.stdout : Buffer.from(res.stdout))
            if (res.stderr) proc.stderr.emit('data', Buffer.isBuffer(res.stderr) ? res.stderr : Buffer.from(res.stderr))
            proc.emit('exit', res.exitCode, null)
            proc.emit('close', res.exitCode, null)
          },
          err => {
            proc.stderr.emit('data', Buffer.from(String(err?.message || err)))
            proc.emit('exit', 128, null)
            proc.emit('close', 128, null)
          }
        )
      }
    },
    kill: () => true,
    pid: opSeq++
  })

  if (!args.includes('--stdin')) {
    setTimeout(() => proc.stdin.end(), 0)
  }

  return proc
}

export const GitProcess = {
  exec,
  spawn,
  parseError
}

export default {
  GitProcess,
  GitError,
  ExecError,
  exec,
  spawn,
  parseError,
  parseBadConfigValueErrorInfo,
  resolveEmbeddedGitDir,
  resolveGitDir,
  resolveGitExecPath,
  resolveGitBinary
}
