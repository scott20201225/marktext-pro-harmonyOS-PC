import { reactive } from 'vue'

export type OhosEmbeddedKind = 'drawio' | 'geogebra' | 'mindmap' | 'pdf' | 'github-desktop'

export interface OhosFrameState {
  viewId: number
  kind: OhosEmbeddedKind
  filePath: string
  url: string
  srcdoc?: string
  visible: boolean
  frameWin: Window | null
  frameLoaded: boolean
  pendingCss: Array<{ key?: string; css: string }>
  pendingIpc: Array<{ channel: string; args: unknown[] }>
  listeners: Map<string, Set<(...args: unknown[]) => void>>
  onceListeners: Map<string, Set<(...args: unknown[]) => void>>
}

const frames = reactive(new Map<number, OhosFrameState>())
const frameEls = new Map<number, HTMLIFrameElement>()
let initialized = false

const decodeDataHtmlUrl = (url: string): string | null => {
  if (!url.startsWith('data:text/html')) return null
  const commaIdx = url.indexOf(',')
  if (commaIdx === -1) return null
  const header = url.slice(0, commaIdx).toLowerCase()
  const body = url.slice(commaIdx + 1)
  try {
    return header.includes(';base64') ? atob(body) : decodeURIComponent(body)
  } catch {
    return body
  }
}

const injectBridgeIntoSrcdoc = (html: string): string => {
  const script =
    '<script>(function(){window.addEventListener("error",function(e){try{window.electron&&window.electron.ipcRenderer&&window.electron.ipcRenderer.send("mt::ohos-view::host-error",String(e.message||e.error||"err"))}catch(_){}});if(!window.electron&&window.parent&&window.parent.__ohosCreateFrameBridge){window.electron=window.parent.__ohosCreateFrameBridge(window);}})();</script>'
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, (m) => `${m}${script}`)
  }
  return `${script}${html}`
}

const deliverToFrame = (state: OhosFrameState, channel: string, args: unknown[]): void => {
  if (!state.frameLoaded) {
    state.pendingIpc.push({ channel, args })
    return
  }
  const event = {}
  const set = state.listeners.get(channel)
  if (set) {
    for (const fn of Array.from(set)) {
      try {
        fn(event, ...args)
      } catch (err) {
        console.error(`[ohosFrameStore] listener error on ${channel}:`, err)
      }
    }
  }
  const onceSet = state.onceListeners.get(channel)
  if (onceSet) {
    state.onceListeners.delete(channel)
    for (const fn of Array.from(onceSet)) {
      try {
        fn(event, ...args)
      } catch (err) {
        console.error(`[ohosFrameStore] once error on ${channel}:`, err)
      }
    }
  }
}

const applyCssToFrame = (
  el: HTMLIFrameElement | undefined,
  css: string,
  key?: string
): boolean => {
  try {
    const doc = el?.contentDocument
    if (!doc || !doc.head) return false
    const style = doc.createElement('style')
    if (key) style.setAttribute('data-ohos-css-key', key)
    style.textContent = css
    doc.head.appendChild(style)
    return true
  } catch {
    return false
  }
}

export const registerFrameElement = (viewId: number, el: HTMLIFrameElement | null): void => {
  if (el) {
    frameEls.set(viewId, el)
  } else {
    frameEls.delete(viewId)
  }
}

export const markFrameLoaded = (viewId: number, el: HTMLIFrameElement | null): void => {
  const state = frames.get(viewId)
  window.electron?.ipcRenderer?.send('mt::ohos-view::log' as never, {
    level: 'info',
    message: `markFrameLoaded viewId=${viewId} hasState=${Boolean(state)} hasBridge=${Boolean((el?.contentWindow as { electron?: unknown } | null)?.electron)}`
  })
  if (!state) return
  if (el) {
    frameEls.set(viewId, el)
    state.frameWin = el.contentWindow
  }
  state.frameLoaded = true

  if (state.pendingCss.length > 0) {
    const cssList = state.pendingCss.splice(0, state.pendingCss.length)
    for (const item of cssList) {
      applyCssToFrame(el || frameEls.get(viewId), item.css, item.key)
    }
  }

  if (state.pendingIpc.length > 0) {
    const queued = state.pendingIpc.splice(0, state.pendingIpc.length)
    for (const item of queued) {
      deliverToFrame(state, item.channel, item.args)
    }
  }

  window.electron?.ipcRenderer?.send('mt::ohos-view::frame-loaded', { viewId })
}

const findViewIdForWindow = (win: Window): number | null => {
  for (const [viewId, el] of frameEls.entries()) {
    try {
      if (el.contentWindow === win) return viewId
    } catch {}
  }
  for (const [viewId, state] of frames.entries()) {
    if (state.frameWin === win) return viewId
  }
  return null
}

const createBridgeForWindow = (frameWin: Window) => {
  const resolvedId = findViewIdForWindow(frameWin)
  if (resolvedId !== null) {
    const state = frames.get(resolvedId)
    if (state) state.frameWin = frameWin
  }

  const getViewId = (): number | null => resolvedId ?? findViewIdForWindow(frameWin)
  const hostElectron = window.electron

  return {
    process: hostElectron?.process,
    shell: hostElectron?.shell,
    webFrame: hostElectron?.webFrame,
    clipboard: hostElectron?.clipboard,
    ipcRenderer: {
      send: (channel: string, ...args: unknown[]) => {
        const viewId = getViewId()
        if (viewId === null) return
        hostElectron.ipcRenderer.send('mt::ohos-view::from-frame-send', {
          viewId,
          channel,
          args
        })
      },
      sendSync: (channel: string, ...args: unknown[]) => {
        return hostElectron.ipcRenderer.sendSync(channel as never, ...args)
      },
      invoke: (channel: string, ...args: unknown[]) => {
        const viewId = getViewId()
        if (viewId === null) return Promise.resolve(undefined)
        return hostElectron.ipcRenderer.invoke('mt::ohos-view::from-frame-invoke', {
          viewId,
          channel,
          args
        })
      },
      on: (channel: string, listener: (...args: unknown[]) => void) => {
        const viewId = getViewId()
        const state = viewId !== null ? frames.get(viewId) : undefined
        if (!state) return () => {}
        let set = state.listeners.get(channel)
        if (!set) {
          set = new Set()
          state.listeners.set(channel, set)
        }
        set.add(listener)
        return () => state.listeners.get(channel)?.delete(listener)
      },
      once: (channel: string, listener: (...args: unknown[]) => void) => {
        const viewId = getViewId()
        const state = viewId !== null ? frames.get(viewId) : undefined
        if (!state) return () => {}
        let set = state.onceListeners.get(channel)
        if (!set) {
          set = new Set()
          state.onceListeners.set(channel, set)
        }
        set.add(listener)
        return () => state.onceListeners.get(channel)?.delete(listener)
      },
      removeListener: (channel: string, listener: (...args: unknown[]) => void) => {
        const viewId = getViewId()
        const state = viewId !== null ? frames.get(viewId) : undefined
        state?.listeners.get(channel)?.delete(listener)
        state?.onceListeners.get(channel)?.delete(listener)
      },
      removeAllListeners: (channel: string) => {
        const viewId = getViewId()
        const state = viewId !== null ? frames.get(viewId) : undefined
        state?.listeners.delete(channel)
        state?.onceListeners.delete(channel)
      }
    }
  }
}

export const initOhosFrameStore = (): void => {
  const plat = String(window.electron?.process?.platform || '')
  if (plat !== 'ohos' && plat !== 'openharmony') return
  if (initialized) return
  initialized = true

  const logRemote = (level: string, message: string): void => {
    try {
      window.electron?.ipcRenderer?.send('mt::ohos-view::log' as never, { level, message })
    } catch {}
  }

  logRemote('info', 'initOhosFrameStore ready')

  ;(window as unknown as { __ohosCreateFrameBridge: typeof createBridgeForWindow }).__ohosCreateFrameBridge =
    createBridgeForWindow

  const pendingVisibility = new Map<number, boolean>()

  window.electron.ipcRenderer.on(
    'mt::ohos-view::load' as never,
    (_ev: unknown, payload: { viewId: number; kind: OhosEmbeddedKind; filePath: string; url: string; visible?: boolean }) => {
      logRemote('info', `renderer got load viewId=${payload.viewId} kind=${payload.kind}`)
      const existing = frames.get(payload.viewId)
      const html = decodeDataHtmlUrl(payload.url)
      const srcdoc = html !== null ? injectBridgeIntoSrcdoc(html) : undefined
      const initialVisible = pendingVisibility.has(payload.viewId)
        ? Boolean(pendingVisibility.get(payload.viewId))
        : Boolean(payload.visible)
      pendingVisibility.delete(payload.viewId)
      if (existing) {
        existing.url = srcdoc ? '' : payload.url
        existing.srcdoc = srcdoc
        existing.filePath = payload.filePath
        existing.frameLoaded = false
        if (payload.visible !== undefined || initialVisible) {
          existing.visible = initialVisible
        }
        return
      }
      frames.set(payload.viewId, {
        viewId: payload.viewId,
        kind: payload.kind,
        filePath: payload.filePath,
        url: srcdoc ? '' : payload.url,
        srcdoc,
        visible: initialVisible,
        frameWin: null,
        frameLoaded: false,
        pendingCss: [],
        pendingIpc: [],
        listeners: new Map(),
        onceListeners: new Map()
      })
    }
  )

  window.electron.ipcRenderer.on(
    'mt::ohos-view::visible' as never,
    (_ev: unknown, payload: { viewId: number; visible: boolean }) => {
      const state = frames.get(payload.viewId)
      logRemote('info', `visible viewId=${payload.viewId} visible=${payload.visible} found=${Boolean(state)}`)
      if (state) {
        state.visible = Boolean(payload.visible)
      } else {
        pendingVisibility.set(payload.viewId, Boolean(payload.visible))
      }
    }
  )

  window.electron.ipcRenderer.on(
    'mt::ohos-view::dispose' as never,
    (_ev: unknown, payload: { viewId: number }) => {
      pendingVisibility.delete(payload.viewId)
      frames.delete(payload.viewId)
      frameEls.delete(payload.viewId)
    }
  )

  window.electron.ipcRenderer.on(
    'mt::ohos-view::ipc-to-frame' as never,
    (_ev: unknown, payload: { viewId: number; channel: string; args: unknown[] }) => {
      const state = frames.get(payload.viewId)
      logRemote('info', `ipc-to-frame viewId=${payload.viewId} ch=${payload.channel} found=${Boolean(state)} loaded=${state?.frameLoaded}`)
      if (!state) return
      deliverToFrame(state, payload.channel, payload.args || [])
    }
  )

  window.electron.ipcRenderer.on(
    'mt::ohos-view::css' as never,
    (_ev: unknown, payload: { viewId: number; key?: string; css: string }) => {
      const state = frames.get(payload.viewId)
      if (!state) return
      const el = frameEls.get(payload.viewId)
      if (!state.frameLoaded || !applyCssToFrame(el, payload.css, payload.key)) {
        state.pendingCss.push({ key: payload.key, css: payload.css })
      }
    }
  )

  window.electron.ipcRenderer.on(
    'mt::ohos-view::remove-css' as never,
    (_ev: unknown, payload: { viewId: number; key: string }) => {
      const state = frames.get(payload.viewId)
      if (!state || !payload?.key) return
      state.pendingCss = state.pendingCss.filter(item => item.key !== payload.key)
      try {
        const doc = frameEls.get(payload.viewId)?.contentDocument
        if (doc) {
          doc.querySelectorAll(`style[data-ohos-css-key="${payload.key}"]`).forEach(el => el.remove())
        }
      } catch {
        // ignore cross-origin or detached frame
      }
    }
  )

  window.electron.ipcRenderer.on(
    'mt::ohos-view::eval' as never,
    async (_ev: unknown, payload: { viewId: number; evalId: string; code: string }) => {
      const el = frameEls.get(payload.viewId)
      const frameWin = el?.contentWindow as (Window & { eval?: (c: string) => unknown }) | null | undefined
      if (!frameWin) {
        window.electron.ipcRenderer.send('mt::ohos-view::eval-result', {
          evalId: payload.evalId,
          ok: true,
          result: undefined
        })
        return
      }
      try {
        const result = await frameWin.eval(payload.code)
        window.electron.ipcRenderer.send('mt::ohos-view::eval-result', {
          evalId: payload.evalId,
          ok: true,
          result
        })
      } catch (err) {
        window.electron.ipcRenderer.send('mt::ohos-view::eval-result', {
          evalId: payload.evalId,
          ok: false,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    }
  )
}

export const getOhosFramesByKind = (kind: OhosEmbeddedKind): OhosFrameState[] => {
  const list: OhosFrameState[] = []
  for (const state of frames.values()) {
    if (state.kind === kind) list.push(state)
  }
  return list
}
