import { Buffer } from 'buffer'

export interface OhosFrameElectronBridge {
  process?: { platform?: string; arch?: string; resourcesPath?: string; env?: Record<string, string | undefined> }
  shell?: {
    openExternal?: (url: string) => Promise<void>
    openPath?: (fullPath: string) => Promise<string>
    showItemInFolder?: (fullPath: string) => void
  }
  webFrame?: {
    setZoomFactor?: (factor: number) => void
    getZoomFactor?: () => number
  }
  clipboard?: {
    readText?: () => string
    writeText?: (text: string) => void
  }
  ipcRenderer: {
    send: (channel: string, ...args: unknown[]) => void
    sendSync?: <T = unknown>(channel: string, ...args: unknown[]) => T
    invoke: <T = unknown>(channel: string, ...args: unknown[]) => Promise<T>
    on: (channel: string, listener: (...args: unknown[]) => void) => () => void
    once: (channel: string, listener: (...args: unknown[]) => void) => () => void
    removeListener: (channel: string, listener: (...args: unknown[]) => void) => void
    removeAllListeners: (channel: string) => void
  }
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

export interface BridgeResult<T = unknown> {
  ok: boolean
  value?: T
  error?: { message: string; code?: string; errno?: number }
}

let cachedOsInfo: OhosOsInfo | null = null

export const getFrameElectron = (): OhosFrameElectronBridge => {
  const win = window as unknown as {
    electron?: OhosFrameElectronBridge
    parent?: { __ohosCreateFrameBridge?: (w: Window) => OhosFrameElectronBridge }
  }
  if (!win.electron && win.parent && typeof win.parent.__ohosCreateFrameBridge === 'function') {
    win.electron = win.parent.__ohosCreateFrameBridge(window)
  }
  if (!win.electron) {
    throw new Error('HarmonyOS frame bridge (window.electron) is unavailable')
  }
  return win.electron
}

export const sendSyncIpc = <T = unknown>(channel: string, ...args: unknown[]): T => {
  const ipc = getFrameElectron().ipcRenderer
  if (typeof ipc.sendSync !== 'function') {
    throw new Error(`ipcRenderer.sendSync unavailable for ${channel}`)
  }
  return ipc.sendSync<T>(channel, ...args)
}

export const invokeIpc = <T = unknown>(channel: string, ...args: unknown[]): Promise<T> => {
  return getFrameElectron().ipcRenderer.invoke<T>(channel, ...args)
}

export const sendIpc = (channel: string, ...args: unknown[]): void => {
  getFrameElectron().ipcRenderer.send(channel, ...args)
}

export const getOhosOsInfo = (): OhosOsInfo => {
  if (cachedOsInfo) return cachedOsInfo
  try {
    cachedOsInfo = sendSyncIpc<OhosOsInfo>('mt::ohos-os::info')
    return cachedOsInfo
  } catch {
    return {
      homedir: '/data/storage/el2/base',
      tmpdir: '/tmp',
      platform: 'linux',
      arch: 'arm64',
      release: '5.10.0',
      hostname: 'harmonyos-pc',
      type: 'Linux',
      userData: '/data/storage/el2/base',
      resourcesPath: '',
      appPath: '',
      env: {}
    }
  }
}

export const encodeDataForIpc = (data: string | Uint8Array | Buffer): unknown => {
  if (typeof data === 'string') return data
  return { __ohosBufferBase64: Buffer.from(data).toString('base64') }
}

export const decodeIpcBufferOrString = (val: unknown): string | Buffer => {
  if (
    val &&
    typeof val === 'object' &&
    typeof (val as { __ohosBufferBase64?: string }).__ohosBufferBase64 === 'string'
  ) {
    return Buffer.from((val as { __ohosBufferBase64: string }).__ohosBufferBase64, 'base64')
  }
  return val as string
}

export const unwrapBridgeResult = <T>(res: BridgeResult<T>): T => {
  if (!res || !res.ok) {
    const err = new Error(res?.error?.message || 'Bridge operation failed') as NodeJS.ErrnoException
    if (res?.error?.code) err.code = res.error.code
    if (res?.error?.errno !== undefined) err.errno = res.error.errno
    throw err
  }
  return res.value as T
}
