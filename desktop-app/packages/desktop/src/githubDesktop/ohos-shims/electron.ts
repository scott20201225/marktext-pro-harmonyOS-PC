import { EventEmitter } from 'events'
import { getFrameElectron, invokeIpc, sendIpc } from './nodeBridgeClient'

export type IpcRendererEvent = Record<string, unknown>

const bridgeEmitter = new EventEmitter()
const channelProxies = new Map<string, (...args: unknown[]) => void>()

const ensureChannelHook = (channel: string): void => {
  if (channelProxies.has(channel)) return
  const handler = (_event: unknown, ...args: unknown[]) => {
    bridgeEmitter.emit(channel, {}, ...args)
  }
  channelProxies.set(channel, handler)
  try {
    getFrameElectron().ipcRenderer.on(channel, handler)
  } catch {
    // bridge not ready yet
  }
}

export const ipcRenderer = {
  send: (channel: string, ...args: unknown[]) => sendIpc(channel, ...args),
  sendSync: (channel: string, ...args: unknown[]) => getFrameElectron().ipcRenderer.sendSync?.(channel, ...args),
  invoke: (channel: string, ...args: unknown[]) => invokeIpc(channel, ...args),
  on: (channel: string, listener: (...args: unknown[]) => void) => {
    ensureChannelHook(channel)
    bridgeEmitter.on(channel, listener)
    return ipcRenderer
  },
  once: (channel: string, listener: (...args: unknown[]) => void) => {
    ensureChannelHook(channel)
    bridgeEmitter.once(channel, listener)
    return ipcRenderer
  },
  removeListener: (channel: string, listener: (...args: unknown[]) => void) => {
    bridgeEmitter.removeListener(channel, listener)
    return ipcRenderer
  },
  off: (channel: string, listener: (...args: unknown[]) => void) => {
    bridgeEmitter.off(channel, listener)
    return ipcRenderer
  },
  removeAllListeners: (channel?: string) => {
    if (channel) bridgeEmitter.removeAllListeners(channel)
    else bridgeEmitter.removeAllListeners()
    return ipcRenderer
  }
}

export const clipboard = {
  readText: (): string => {
    try {
      return getFrameElectron().clipboard?.readText?.() ?? ''
    } catch {
      return ''
    }
  },
  writeText: (text: string): void => {
    try {
      getFrameElectron().clipboard?.writeText?.(text)
    } catch {
      navigator.clipboard?.writeText?.(text).catch(() => undefined)
    }
  },
  readBookmark: () => ({ title: '', url: '' }),
  writeBookmark: () => undefined,
  clear: () => undefined
}

export const shell = {
  beep: () => undefined,
  openExternal: (url: string) => invokeIpc('open-external', url),
  openPath: (fullPath: string) => invokeIpc('mt::shell::open-path', fullPath),
  showItemInFolder: (fullPath: string) => {
    void invokeIpc('show-item-in-folder', fullPath)
  },
  trashItem: (fullPath: string) => invokeIpc('move-to-trash', fullPath)
}

export const webFrame = {
  setZoomFactor: (factor: number) => {
    getFrameElectron().webFrame?.setZoomFactor?.(factor)
  },
  getZoomFactor: (): number => {
    return getFrameElectron().webFrame?.getZoomFactor?.() ?? 1
  }
}

export const webUtils = {
  getPathForFile: (file: File & { path?: string }): string => file?.path || file?.name || ''
}

export const app = {
  getPath: (name: string) => sendIpc('get-path', name),
  getAppPath: () => '',
  getVersion: () => '1.4.1',
  getName: () => 'GitHub Desktop'
}

export default {
  ipcRenderer,
  clipboard,
  shell,
  webFrame,
  webUtils,
  app
}
