import path from 'path'
import fs from 'fs'
import { app, BrowserWindow, screen, nativeTheme } from 'electron'
import log from 'electron-log'
import { isDarkThemeId } from '../../common/theme'
import { onInternalChannel } from '../utils/internalIpc'
import { getClipboardService } from '../clipboard'
import { isOsx } from '../config'
import { isHarmonyOS } from '../../ohos/ohosWebViewShim'
import { getCaptureWindowManager } from './captureWindow'

export class ClipboardModalWindow {
  private _win: BrowserWindow | null = null
  private _isReady: boolean = false
  private _isNativeMode: boolean = false
  private _wasMarkNoteActive: boolean = false
  private _activeDisplayId: number | null = null
  private _pendingShowPayload: Record<string, unknown> | null = null
  private _lastShownAt: number = 0
  private _lastBounds: { x: number; y: number; width: number; height: number } | null = null

  public get isNativeMode(): boolean {
    return this._isNativeMode
  }

  private _getOhosHostWindow(): BrowserWindow | null {
    const focused = BrowserWindow.getFocusedWindow()
    if (focused && !focused.isDestroyed() && focused !== this._win) {
      const url = focused.webContents?.getURL?.() || ''
      if (!url.includes('#/pin') && !url.includes('#/capture')) {
        return focused
      }
    }
    for (const candidate of BrowserWindow.getAllWindows()) {
      if (candidate.isDestroyed() || candidate === this._win) continue
      const url = candidate.webContents?.getURL?.() || ''
      if (!url.includes('#/pin') && !url.includes('#/capture') && !url.includes('#/clipboard')) {
        return candidate
      }
    }
    return null
  }

  public sendToTarget(channel: string, ...args: unknown[]): void {
    if (this._win && !this._win.isDestroyed()) {
      this._win.webContents.send(channel, ...args)
    }
  }

  constructor() {
    // Pure lazy loading: do not eagerly create floating window at application startup,
    // which interferes with macOS keyWindow activation and text input context.
    onInternalChannel('broadcast-preferences-changed', (change: Record<string, unknown>) => {
      if (!this._win || this._win.isDestroyed() || !change) return
      if (
        'theme' in change ||
        'followSystemTheme' in change ||
        'language' in change ||
        'frostedGlass' in change
      ) {
        const { theme, lang, frostedGlass } = this._getAppAppearance()
        if (isOsx) {
          this._win.setVibrancy(frostedGlass ? 'under-window' : null)
        }
        this._win.webContents.send('mt::user-preference', {
          theme,
          language: lang,
          frostedGlass
        })
      }
    })
    nativeTheme.on('updated', () => {
      if (!this._win || this._win.isDestroyed()) return
      const { theme, lang } = this._getAppAppearance()
      this._win.webContents.send('mt::user-preference', { theme, language: lang })
    })
  }

  private _getAppAppearance(): { theme: string; isDark: boolean; lang: string; frostedGlass: boolean } {
    let theme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
    let lang = 'zh-CN'
    let frostedGlass = false
    try {
      const prefFile = path.join(app.getPath('userData'), 'preferences.json')
      if (fs.existsSync(prefFile)) {
        const data = JSON.parse(fs.readFileSync(prefFile, 'utf-8'))
        if (typeof data.language === 'string' && data.language) {
          lang = data.language
        }
        if (typeof data.frostedGlass === 'boolean') {
          frostedGlass = data.frostedGlass
        } else if (typeof data.editorFrostedGlass === 'boolean') {
          frostedGlass = data.editorFrostedGlass
        }
        if (data.followSystemTheme) {
          theme = nativeTheme.shouldUseDarkColors
            ? data.darkModeTheme || 'dark'
            : data.lightModeTheme || 'light'
        } else if (typeof data.theme === 'string' && data.theme) {
          theme = data.theme
        }
      }
    } catch (err) {
      log.warn('[ClipboardModal] Failed to read preferences.json:', err as Error)
    }
    if (!isOsx) {
      frostedGlass = false
    }
    return { theme, isDark: isDarkThemeId(theme), lang, frostedGlass }
  }

  private _createWindow(initialBounds?: { x: number; y: number; width: number; height: number }): void {
    if (!app.isReady()) return

    const winWidth = 760
    const winHeight = 544

    let initX: number
    let initY: number

    if (initialBounds) {
      initX = initialBounds.x
      initY = initialBounds.y
    } else {
      const cursorPoint = screen.getCursorScreenPoint()
      const currentDisplay = screen.getDisplayNearestPoint(cursorPoint)
      const { x: dispX, y: dispY, width: dispW, height: dispH } = currentDisplay.workArea
      initX = Math.round(dispX + (dispW - winWidth) / 2)
      initY = Math.round(dispY + (dispH - winHeight) / 2)
    }

    const { theme: initTheme, isDark: initIsDark, lang: initLang, frostedGlass: initFrosted } = this._getAppAppearance()
    const ohos = isHarmonyOS()

    this._win = new BrowserWindow({
      x: Math.round(initX),
      y: Math.round(initY),
      width: winWidth,
      height: winHeight,
      minWidth: winWidth,
      maxWidth: winWidth,
      minHeight: winHeight,
      maxHeight: winHeight,
      fullscreen: false,
      fullscreenable: false,
      type: isOsx ? 'panel' : undefined,
      frame: false,
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      closable: true,
      alwaysOnTop: true,
      skipTaskbar: !ohos,
      show: ohos,
      transparent: !ohos,
      backgroundColor: ohos ? (initIsDark ? '#1e222a' : '#ffffff') : undefined,
      hasShadow: true,
      vibrancy: isOsx && initFrosted ? 'under-window' : undefined,
      visualEffectState: isOsx ? 'active' : undefined,
      webPreferences: {
        preload: path.join(__dirname, '../preload/index.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    })

    const topLevel = 'floating'
    this._win.setAlwaysOnTop(true, topLevel)
    if (ohos) {
      try {
        this._win.setMovable(true)
      } catch {}
    } else {
      this._win.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true
      })
    }

    const baseUrl =
      process.env.NODE_ENV === 'development'
        ? process.env['ELECTRON_RENDERER_URL']!
        : `file://${path.join(__dirname, '../renderer/index.html')}`

    const url = new URL(baseUrl)
    url.searchParams.set('wid', String(this._win.id))
    url.searchParams.set('type', 'clipboard')
    try {
      url.searchParams.set('udp', app.getPath('userData'))
    } catch {}
    url.searchParams.set('theme', initTheme)
    url.searchParams.set('lang', initLang)
    url.searchParams.set('frosted', initFrosted ? '1' : '0')
    url.hash = '/clipboard'

    this._win.loadURL(url.toString())

    this._win.webContents.once('did-finish-load', () => {
      this._isReady = true
      if (this._win && !this._win.isDestroyed() && this._pendingShowPayload) {
        this._win.webContents.send('mt::clipboard-modal-show', this._pendingShowPayload)
      }
    })

    this._win.on('blur', () => {
      // On HarmonyOS PC, keep the clipboard window open as an independent tool window
      // (dismissed via Esc / ✕ / Ctrl+Shift+2 / item action) so clicking desktop/main app
      // does not destroy it or trigger hideAbility/showAbility glitches.
      if (isHarmonyOS()) {
        return
      }
      if (this._win && !this._win.isDestroyed() && this._win.isVisible()) {
        this.hide()
      }
    })

    this._win.on('closed', () => {
      this._win = null
      this._isReady = false
    })
  }

  public async show(isNativeMode: boolean = false): Promise<void> {
    this._isNativeMode = isNativeMode

    const cursorPoint = screen.getCursorScreenPoint()
    const currentDisplay = screen.getDisplayNearestPoint(cursorPoint)
    const { x: dispX, y: dispY, width: dispW, height: dispH } = currentDisplay.workArea

    const winWidth = 760
    const winHeight = 544
    const useSavedBounds = isHarmonyOS() && this._lastBounds !== null
    const posX = useSavedBounds
      ? Math.round(this._lastBounds!.x)
      : Math.round(dispX + (dispW - winWidth) / 2)
    const posY = useSavedBounds
      ? Math.round(this._lastBounds!.y)
      : Math.round(dispY + (dispH - winHeight) / 2)

    const justCreated = !this._win || this._win.isDestroyed()
    if (justCreated && isHarmonyOS()) {
      const sinceCaptureClose = Date.now() - getCaptureWindowManager().lastClosedAt
      if (sinceCaptureClose >= 0 && sinceCaptureClose < 280) {
        const waitMs = 280 - sinceCaptureClose
        log.info(`[ClipboardModal] Waiting ${waitMs}ms for OHOS ability restore after capture close`)
        await new Promise<void>((resolve) => setTimeout(resolve, waitMs))
      }
    }
    if (justCreated && (!this._win || this._win.isDestroyed())) {
      this._createWindow({ x: posX, y: posY, width: winWidth, height: winHeight })
    }

    if (!this._win) return

    this._activeDisplayId = currentDisplay.id
    const currentFocused = BrowserWindow.getFocusedWindow()
    const activeDisplay =
      currentFocused && !currentFocused.isDestroyed()
        ? screen.getDisplayMatching(currentFocused.getBounds())
        : null
    this._wasMarkNoteActive = activeDisplay !== null && activeDisplay.id === currentDisplay.id

    // Immediately poll clipboard only when clipboard history is enabled
    const clipboardService = getClipboardService()
    const config = clipboardService.getConfig()
    if (config.enabled) {
      try {
        await Promise.race([
          clipboardService.checkClipboardNow(),
          new Promise<void>((resolve) => setTimeout(resolve, 400))
        ])
      } catch (err) {
        log.warn('[ClipboardModal] checkClipboardNow error:', err as Error)
      }
    }

    // Safety: ensure history modal never stays in full-screen state
    if (this._win.isFullScreen()) {
      this._win.setFullScreen(false)
    }

    // Set bounds accurately onto cursor display workArea
    if (!justCreated || !isHarmonyOS()) {
      this._win.setBounds({ x: posX, y: posY, width: winWidth, height: winHeight })
    }
    const topLevel = 'floating'
    this._win.setAlwaysOnTop(true, topLevel)
    if (!isHarmonyOS()) {
      this._win.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true
      })
    }
    this._win.moveTop()

    if (isOsx) {
      // Crucial: showInactive() displays on top of native full-screen apps without triggering
      // macOS application activation or space jumping!
      this._win.showInactive()
      this._win.focus()
      this._win.webContents?.focus()
    } else if (isHarmonyOS()) {
      if (!justCreated) {
        try {
          if (typeof this._win.moveTop === 'function') {
            this._win.moveTop()
          }
        } catch {}
        this._win.show()
      }
      this._win.focus()
      this._win.webContents?.focus()
    } else {
      this._win.show()
      this._win.focus()
      this._win.webContents?.focus()
    }

    const { isDark, lang, frostedGlass } = this._getAppAppearance()
    if (isOsx) {
      this._win.setVibrancy(frostedGlass ? 'under-window' : null)
    }
    const payload = {
      history: clipboardService.history,
      config,
      isDark,
      lang,
      frostedGlass
    }
    this._pendingShowPayload = payload
    this._lastShownAt = Date.now()
    if (this._isReady) {
      this._win.webContents.send('mt::clipboard-modal-show', payload)
    }
  }

  public hide(): void {
    if (!this._win || this._win.isDestroyed()) return
    if (isHarmonyOS()) {
      const win = this._win
      this._win = null
      this._isReady = false
      this._pendingShowPayload = null
      try {
        const b = win.getBounds()
        if (b && b.width > 0 && b.height > 0) {
          this._lastBounds = { x: b.x, y: b.y, width: b.width, height: b.height }
        }
      } catch {}
      try {
        win.removeAllListeners('closed')
      } catch {}
      try {
        if (!win.isDestroyed()) {
          win.close()
        }
      } catch {}
      return
    }
    if (this._win.isVisible()) {
      this._win.hide()
    }
  }

  public getWindowBounds(): { x: number; y: number; width: number; height: number } | null {
    if (!this._win || this._win.isDestroyed()) return null
    try {
      const b = this._win.getBounds()
      return { x: b.x, y: b.y, width: b.width, height: b.height }
    } catch {
      return null
    }
  }

  public setWindowPosition(x: number, y: number): void {
    if (!this._win || this._win.isDestroyed()) return
    const nextX = Math.round(x)
    const nextY = Math.round(y)
    try {
      const b = this._win.getBounds()
      this._lastBounds = { x: nextX, y: nextY, width: b.width || 760, height: b.height || 544 }
    } catch {
      this._lastBounds = { x: nextX, y: nextY, width: 760, height: 544 }
    }
    this._win.setPosition(nextX, nextY)
  }

  public dragBy(dx: number, dy: number): void {
    if (!this._win || this._win.isDestroyed()) return
    const [currX, currY] = this._win.getPosition()
    this.setWindowPosition(currX + dx, currY + dy)
  }

  public restoreEditorFocus(): void {
    // Intentionally no-op: auxiliary window close/hide must never steal focus or switch spaces to MarkNotePro!
  }

  private _isShowing = false
  private _lastToggleAt = 0

  public toggle(isNativeMode: boolean = false): void {
    const now = Date.now()
    if (now - this._lastToggleAt < 300) {
      log.info('[ClipboardModal] toggle ignored due to debounce cooldown')
      return
    }
    this._lastToggleAt = now
    this._isNativeMode = isNativeMode

    if (this._isShowing) {
      log.info('[ClipboardModal] toggle ignored while show is in flight')
      return
    }

    if (this._win && !this._win.isDestroyed() && this._win.isVisible()) {
      if (isHarmonyOS()) {
        let focused = true
        try {
          focused = this._win.isFocused()
        } catch {}
        if (!focused) {
          log.info('[ClipboardModal] toggle: existing OHOS modal unfocused, closing and recreating focused')
          this.hide()
          void this._safeShow(isNativeMode)
          return
        }
      }
      log.info('[ClipboardModal] toggle: hiding active modal')
      this.hide()
    } else {
      log.info(`[ClipboardModal] toggle: showing modal (isNativeMode=${isNativeMode})`)
      void this._safeShow(isNativeMode)
    }
  }

  private async _safeShow(isNativeMode: boolean): Promise<void> {
    if (this._isShowing) return
    this._isShowing = true
    try {
      await this.show(isNativeMode)
    } catch (err) {
      log.error('[ClipboardModal] show failed:', err as Error)
    } finally {
      this._isShowing = false
    }
  }

  public get win(): BrowserWindow | null {
    return this._win
  }
}

let clipboardModalInstance: ClipboardModalWindow | null = null

export const getClipboardModalWindow = (): ClipboardModalWindow => {
  if (!clipboardModalInstance) {
    clipboardModalInstance = new ClipboardModalWindow()
  }
  return clipboardModalInstance
}
