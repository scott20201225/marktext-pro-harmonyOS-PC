import { BrowserWindow, ipcMain, type WebContentsView } from 'electron'
import log from 'electron-log'
import { pathToFileURL } from 'url'

export type OhosEmbeddedKind = 'drawio' | 'geogebra' | 'mindmap' | 'pdf' | 'github-desktop'

interface OhosViewRecord {
  viewId: number
  kind: OhosEmbeddedKind
  win: BrowserWindow
  filePath: string
  view: WebContentsView
  webContents: MockWebContents
  loaded: boolean
  frameLoaded: boolean
  visible: boolean
  destroyed: boolean
  listeners: Map<string, Set<(...args: unknown[]) => void>>
  onceListeners: Map<string, Set<(...args: unknown[]) => void>>
  pendingSends: Array<{ channel: string; args: unknown[] }>
  pendingCss: Array<{ key: string; css: string }>
  loadWaiters: Array<() => void>
}

interface MockWebContents {
  id: number
  isDestroyed: () => boolean
  close: () => void
  loadURL: (url: string) => Promise<void>
  loadFile: (filePath: string) => Promise<void>
  send: (channel: string, ...args: unknown[]) => void
  on: (event: string, listener: (...args: unknown[]) => void) => MockWebContents
  once: (event: string, listener: (...args: unknown[]) => void) => MockWebContents
  off: (event: string, listener: (...args: unknown[]) => void) => MockWebContents
  removeListener: (event: string, listener: (...args: unknown[]) => void) => MockWebContents
  removeAllListeners: (event?: string) => MockWebContents
  insertCSS: (css: string) => Promise<string>
  removeInsertedCSS: (key: string) => Promise<void>
  executeJavaScript: (code: string, userGesture?: boolean) => Promise<unknown>
  capturePage: () => Promise<{ isEmpty: () => boolean; toDataURL: () => string }>
  print: (_options?: unknown, cb?: (success: boolean, failureReason: string) => void) => void
  printToPDF: (_options?: unknown) => Promise<Buffer>
  getZoomFactor: () => number
  setZoomFactor: (factor: number) => void
  setWindowOpenHandler: (handler: unknown) => void
  session: {
    webRequest: {
      onBeforeRequest: () => void
      onBeforeSendHeaders: () => void
      onHeadersReceived: () => void
    }
  }
}

const viewRegistry = new Map<number, OhosViewRecord>()
const attachedByWindow = new Map<number, Set<number>>()
const onHandlers = new Map<string, Set<(...args: unknown[]) => void>>()
const onceHandlers = new Map<string, Set<(...args: unknown[]) => void>>()
const handleHandlers = new Map<string, (...args: unknown[]) => unknown>()
const pendingEvals = new Map<
  string,
  { resolve: (value: unknown) => void; reject: (err: unknown) => void; timer: ReturnType<typeof setTimeout> }
>()

let nextViewId = -100
let nextEvalSeq = 1
let cssKeySeq = 1
let ipcShimInstalled = false

export const isHarmonyOS = (): boolean =>
  process.platform === 'ohos' || process.platform === 'openharmony'

const sendToHostWindow = (win: BrowserWindow, channel: string, payload: unknown): void => {
  if (!win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) {
    win.webContents.send(channel, payload)
  }
}

const emitViewEvent = (record: OhosViewRecord, eventName: string, ...args: unknown[]): void => {
  const regular = record.listeners.get(eventName)
  if (regular) {
    for (const fn of Array.from(regular)) {
      try {
        fn(...args)
      } catch (err) {
        console.error(`[ohosWebViewShim] listener error on ${eventName}:`, err)
      }
    }
  }
  const onceSet = record.onceListeners.get(eventName)
  if (onceSet) {
    record.onceListeners.delete(eventName)
    for (const fn of Array.from(onceSet)) {
      try {
        fn(...args)
      } catch (err) {
        console.error(`[ohosWebViewShim] once listener error on ${eventName}:`, err)
      }
    }
  }
}

export const createOhosEmbeddedWebContentsView = (
  kind: OhosEmbeddedKind,
  win: BrowserWindow,
  filePath: string
): WebContentsView => {
  const viewId = nextViewId--
  const record: OhosViewRecord = {
    viewId,
    kind,
    win,
    filePath,
    view: null as unknown as WebContentsView,
    webContents: null as unknown as MockWebContents,
    loaded: false,
    frameLoaded: false,
    visible: false,
    destroyed: false,
    listeners: new Map(),
    onceListeners: new Map(),
    pendingSends: [],
    pendingCss: [],
    loadWaiters: []
  }

  let zoomFactor = 1
  const webContents: MockWebContents = {
    id: viewId,
    isDestroyed: () => record.destroyed || win.isDestroyed(),
    close: () => {
      disposeOhosEmbeddedView(win, mockView)
    },
    loadFile: (filePathArg: string) => {
      return webContents.loadURL(pathToFileURL(filePathArg).toString())
    },
    getZoomFactor: () => zoomFactor,
    setZoomFactor: (factor: number) => {
      if (typeof factor === 'number' && factor > 0) zoomFactor = factor
    },
    setWindowOpenHandler: () => undefined,
    session: {
      webRequest: {
        onBeforeRequest: () => undefined,
        onBeforeSendHeaders: () => undefined,
        onHeadersReceived: () => undefined
      }
    },
    loadURL: (url: string) => {
      record.loaded = true
      record.frameLoaded = false
      log.info(`[ohos-view] loadURL id=${viewId} kind=${kind} url=${url.slice(0, 120)}`)
      return new Promise<void>((resolve) => {
        let settled = false
        const done = () => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve()
        }
        const timer = setTimeout(() => {
          log.warn(`[ohos-view] loadURL timeout id=${viewId} kind=${kind}`)
          done()
        }, 20000)
        record.loadWaiters.push(done)
        sendToHostWindow(win, 'mt::ohos-view::load', {
          viewId,
          kind,
          filePath,
          url,
          visible: record.visible
        })
      })
    },
    send: (channel: string, ...args: unknown[]) => {
      if (webContents.isDestroyed()) return
      if (!record.frameLoaded) {
        record.pendingSends.push({ channel, args })
        return
      }
      sendToHostWindow(win, 'mt::ohos-view::ipc-to-frame', {
        viewId,
        channel,
        args
      })
    },
    on: (event: string, listener: (...args: unknown[]) => void) => {
      let set = record.listeners.get(event)
      if (!set) {
        set = new Set()
        record.listeners.set(event, set)
      }
      set.add(listener)
      return webContents
    },
    once: (event: string, listener: (...args: unknown[]) => void) => {
      let set = record.onceListeners.get(event)
      if (!set) {
        set = new Set()
        record.onceListeners.set(event, set)
      }
      set.add(listener)
      return webContents
    },
    off: (event: string, listener: (...args: unknown[]) => void) => {
      return webContents.removeListener(event, listener)
    },
    removeListener: (event: string, listener: (...args: unknown[]) => void) => {
      record.listeners.get(event)?.delete(listener)
      record.onceListeners.get(event)?.delete(listener)
      return webContents
    },
    removeAllListeners: (event?: string) => {
      if (event) {
        record.listeners.delete(event)
        record.onceListeners.delete(event)
      } else {
        record.listeners.clear()
        record.onceListeners.clear()
      }
      return webContents
    },
    insertCSS: async (css: string) => {
      const key = `ohos-css-${cssKeySeq++}`
      if (!webContents.isDestroyed()) {
        if (!record.frameLoaded) {
          record.pendingCss.push({ key, css })
        } else {
          sendToHostWindow(win, 'mt::ohos-view::css', { viewId, key, css })
        }
      }
      return key
    },
    removeInsertedCSS: async (key: string) => {
      if (!key || webContents.isDestroyed()) return
      record.pendingCss = record.pendingCss.filter(item => item.key !== key)
      if (record.frameLoaded) {
        sendToHostWindow(win, 'mt::ohos-view::remove-css', { viewId, key })
      }
    },
    executeJavaScript: (code: string) => {
      if (webContents.isDestroyed()) {
        return Promise.resolve(undefined)
      }
      const evalId = `ohos-eval-${nextEvalSeq++}`
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingEvals.delete(evalId)
          resolve(undefined)
        }, 15000)
        pendingEvals.set(evalId, { resolve, reject, timer })
        sendToHostWindow(win, 'mt::ohos-view::eval', { viewId, evalId, code })
      })
    },
    capturePage: async () => ({
      isEmpty: () => true,
      toDataURL: () => ''
    }),
    print: (_options?: unknown, cb?: (success: boolean, failureReason: string) => void) => {
      cb?.(false, 'Printing is not supported in embedded HarmonyOS view')
    },
    printToPDF: async () => Buffer.alloc(0)
  }

  const mockView = {
    webContents,
    setBackgroundColor: () => undefined,
    setBorderRadius: () => undefined,
    setBounds: () => undefined,
    getBounds: () => ({ x: 0, y: 0, width: 0, height: 0 })
  } as unknown as WebContentsView

  record.view = mockView
  record.webContents = webContents
  viewRegistry.set(viewId, record)

  win.once('closed', () => {
    record.destroyed = true
    viewRegistry.delete(viewId)
    attachedByWindow.delete(win.id)
  })

  return mockView
}

export const attachOhosEmbeddedView = (win: BrowserWindow, view: WebContentsView): boolean => {
  const viewId = view?.webContents?.id
  const record = typeof viewId === 'number' ? viewRegistry.get(viewId) : undefined
  if (!record || win.isDestroyed()) return false

  let attached = attachedByWindow.get(win.id)
  if (!attached) {
    attached = new Set()
    attachedByWindow.set(win.id, attached)
  }
  const wasAttached = attached.has(viewId)
  attached.add(viewId)
  record.visible = true
  sendToHostWindow(win, 'mt::ohos-view::visible', {
    viewId,
    kind: record.kind,
    filePath: record.filePath,
    visible: true
  })
  return wasAttached
}

export const detachOhosEmbeddedView = (win: BrowserWindow, view: WebContentsView): void => {
  const viewId = view?.webContents?.id
  const record = typeof viewId === 'number' ? viewRegistry.get(viewId) : undefined
  if (!record) return
  attachedByWindow.get(win.id)?.delete(viewId)
  record.visible = false
  if (!win.isDestroyed()) {
    sendToHostWindow(win, 'mt::ohos-view::visible', {
      viewId,
      kind: record.kind,
      filePath: record.filePath,
      visible: false
    })
  }
}

export const disposeOhosEmbeddedView = (win: BrowserWindow, view: WebContentsView): void => {
  const viewId = view?.webContents?.id
  const record = typeof viewId === 'number' ? viewRegistry.get(viewId) : undefined
  if (!record) return
  record.destroyed = true
  detachOhosEmbeddedView(win, view)
  viewRegistry.delete(viewId)
  if (!win.isDestroyed()) {
    sendToHostWindow(win, 'mt::ohos-view::dispose', { viewId })
  }
}

export const resolveOhosOwnerWindow = (sender: Electron.WebContents | { id?: number }): BrowserWindow | null => {
  const senderId = typeof sender?.id === 'number' ? sender.id : null
  if (senderId !== null && senderId < 0) {
    const rec = viewRegistry.get(senderId)
    return rec && !rec.win.isDestroyed() ? rec.win : null
  }
  return null
}

export const installOhosWebViewIpcShim = (): void => {
  if (!isHarmonyOS() || ipcShimInstalled) return
  ipcShimInstalled = true

  // Wrap BrowserWindow.fromWebContents so handlers passing synthetic iframe sender still resolve the host window.
  try {
    const origFromWebContents = BrowserWindow.fromWebContents.bind(BrowserWindow)
    ;(BrowserWindow as unknown as { fromWebContents: (wc: Electron.WebContents) => BrowserWindow | null }).fromWebContents = (
      wc: Electron.WebContents
    ) => {
      const owner = resolveOhosOwnerWindow(wc)
      if (owner) return owner
      return origFromWebContents(wc)
    }
  } catch (err) {
    console.warn('[ohosWebViewShim] could not wrap BrowserWindow.fromWebContents:', err)
  }

  const origOn = ipcMain.on.bind(ipcMain)
  const origOnce = ipcMain.once.bind(ipcMain)
  const origRemoveListener = ipcMain.removeListener.bind(ipcMain)
  const origHandle = ipcMain.handle.bind(ipcMain)
  const origRemoveHandler = ipcMain.removeHandler.bind(ipcMain)

  ;(ipcMain as unknown as { on: typeof ipcMain.on }).on = (channel, listener) => {
    if (typeof channel === 'string' && !channel.startsWith('mt::ohos-view::')) {
      let set = onHandlers.get(channel)
      if (!set) {
        set = new Set()
        onHandlers.set(channel, set)
      }
      set.add(listener as (...args: unknown[]) => void)
    }
    return origOn(channel, listener)
  }

  ;(ipcMain as unknown as { once: typeof ipcMain.once }).once = (channel, listener) => {
    if (typeof channel === 'string' && !channel.startsWith('mt::ohos-view::')) {
      let set = onceHandlers.get(channel)
      if (!set) {
        set = new Set()
        onceHandlers.set(channel, set)
      }
      set.add(listener as (...args: unknown[]) => void)
    }
    return origOnce(channel, listener)
  }

  ;(ipcMain as unknown as { removeListener: typeof ipcMain.removeListener }).removeListener = (channel, listener) => {
    if (typeof channel === 'string') {
      onHandlers.get(channel)?.delete(listener as (...args: unknown[]) => void)
      onceHandlers.get(channel)?.delete(listener as (...args: unknown[]) => void)
    }
    return origRemoveListener(channel, listener)
  }

  ;(ipcMain as unknown as { handle: typeof ipcMain.handle }).handle = (channel, listener) => {
    if (typeof channel === 'string' && !channel.startsWith('mt::ohos-view::')) {
      handleHandlers.set(channel, listener as (...args: unknown[]) => unknown)
    }
    return origHandle(channel, listener)
  }

  ;(ipcMain as unknown as { removeHandler: typeof ipcMain.removeHandler }).removeHandler = (channel) => {
    if (typeof channel === 'string') {
      handleHandlers.delete(channel)
    }
    return origRemoveHandler(channel)
  }

  origOn('mt::ohos-view::log', (_event, payload: { level?: string; message?: string }) => {
    log.info(`[ohos-view:${payload?.level || 'info'}] ${payload?.message || ''}`)
  })

  origOn('mt::ohos-view::frame-loaded', (_event, payload: { viewId?: number }) => {
    const viewId = payload?.viewId
    log.info(`[ohos-view] frame-loaded id=${viewId}`)
    if (typeof viewId !== 'number') return
    const record = viewRegistry.get(viewId)
    if (!record || record.destroyed) return

    record.frameLoaded = true

    if (record.pendingCss.length > 0) {
      const cssList = record.pendingCss.splice(0, record.pendingCss.length)
      for (const item of cssList) {
        sendToHostWindow(record.win, 'mt::ohos-view::css', { viewId, key: item.key, css: item.css })
      }
    }

    if (record.pendingSends.length > 0) {
      const queued = record.pendingSends.splice(0, record.pendingSends.length)
      for (const item of queued) {
        sendToHostWindow(record.win, 'mt::ohos-view::ipc-to-frame', {
          viewId,
          channel: item.channel,
          args: item.args
        })
      }
    }

    emitViewEvent(record, 'dom-ready')
    emitViewEvent(record, 'did-finish-load')

    if (record.loadWaiters.length > 0) {
      const waiters = record.loadWaiters.splice(0, record.loadWaiters.length)
      for (const done of waiters) done()
    }
  })

  origOn(
    'mt::ohos-view::eval-result',
    (_event, payload: { evalId?: string; ok?: boolean; result?: unknown; error?: string }) => {
      const entry = payload?.evalId ? pendingEvals.get(payload.evalId) : undefined
      if (!entry) return
      clearTimeout(entry.timer)
      pendingEvals.delete(payload.evalId!)
      if (payload.ok) {
        entry.resolve(payload.result)
      } else {
        entry.reject(new Error(payload.error || 'ohos frame eval failed'))
      }
    }
  )

  origOn(
    'mt::ohos-view::from-frame-send',
    (event, payload: { viewId?: number; channel?: string; args?: unknown[] }) => {
      const { viewId, channel, args = [] } = payload || {}
      if (typeof viewId !== 'number' || typeof channel !== 'string') return
      if (channel === 'mt::ohos-view::log') {
        const item = (args[0] || {}) as { level?: string; message?: string }
        log.info(`[ohos-view:frame:${viewId}:${item.level || 'info'}] ${item.message || ''}`)
        return
      }
      const record = viewRegistry.get(viewId)
      if (!record || record.destroyed) return

      const syntheticEvent = Object.assign(Object.create(Object.getPrototypeOf(event)), event, {
        sender: record.webContents
      })

      const listeners = onHandlers.get(channel)
      if (listeners) {
        for (const fn of Array.from(listeners)) {
          try {
            fn(syntheticEvent, ...args)
          } catch (err) {
            console.error(`[ohosWebViewShim] on(${channel}) error:`, err)
          }
        }
      }
      const onceSet = onceHandlers.get(channel)
      if (onceSet) {
        onceHandlers.delete(channel)
        for (const fn of Array.from(onceSet)) {
          try {
            fn(syntheticEvent, ...args)
          } catch (err) {
            console.error(`[ohosWebViewShim] once(${channel}) error:`, err)
          }
        }
      }
    }
  )

  origHandle(
    'mt::ohos-view::from-frame-invoke',
    async (event, payload: { viewId?: number; channel?: string; args?: unknown[] }) => {
      const { viewId, channel, args = [] } = payload || {}
      if (typeof viewId !== 'number' || typeof channel !== 'string') return undefined
      const record = viewRegistry.get(viewId)
      if (!record || record.destroyed) return undefined
      const handler = handleHandlers.get(channel)
      if (!handler) {
        throw new Error(`No handler registered for '${channel}'`)
      }
      const syntheticEvent = Object.assign(Object.create(Object.getPrototypeOf(event)), event, {
        sender: record.webContents
      })
      return await handler(syntheticEvent, ...args)
    }
  )
}
