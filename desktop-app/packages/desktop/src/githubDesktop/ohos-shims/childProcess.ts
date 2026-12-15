import { EventEmitter } from 'events'

const makeStubChild = () => {
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    stdin: Object.assign(new EventEmitter(), { write: () => true, end: () => undefined }),
    pid: 0,
    kill: () => true
  })
  setTimeout(() => {
    child.emit('error', Object.assign(new Error('Process spawning is unavailable in HarmonyOS sandbox'), { code: 'ENOENT' }))
    child.emit('close', 1, null)
  }, 0)
  return child
}

export const spawn = () => makeStubChild()
export const execFile = (_file: string, _args?: unknown, _opts?: unknown, cb?: (err: Error, stdout: string, stderr: string) => void) => {
  const callback = typeof _opts === 'function' ? _opts : typeof _args === 'function' ? _args : cb
  const err = Object.assign(new Error('execFile unavailable in HarmonyOS sandbox'), { code: 'ENOENT' })
  if (typeof callback === 'function') {
    setTimeout(() => callback(err, '', ''), 0)
  }
  return makeStubChild()
}

export type ChildProcess = ReturnType<typeof makeStubChild>
export type ExecFileOptions = Record<string, unknown>
export type SpawnOptions = Record<string, unknown>

export default {
  spawn,
  execFile
}
