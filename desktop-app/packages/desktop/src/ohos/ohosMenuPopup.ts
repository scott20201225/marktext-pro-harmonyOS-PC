import { BrowserWindow, Menu, ipcMain, screen, type MenuItem, type PopupOptions } from 'electron'

export interface SerializedOhosMenuItem {
  id: string
  label?: string
  type: 'normal' | 'separator' | 'submenu' | 'checkbox' | 'radio'
  enabled: boolean
  checked: boolean
  accelerator?: string
  submenu?: SerializedOhosMenuItem[]
}

interface ActiveOhosPopup {
  menu: Menu
  win: BrowserWindow
  items: Map<string, MenuItem>
  callback?: () => void
  settled: boolean
}

let installed = false
let nextReqId = 1
let nextItemId = 1
const activePopups = new Map<number, ActiveOhosPopup>()

const isHarmonyOS = (): boolean => {
  const plat = String(process.platform)
  return plat === 'ohos' || plat === 'openharmony'
}

const serializeMenuItems = (
  menuItems: MenuItem[],
  itemMap: Map<string, MenuItem>
): SerializedOhosMenuItem[] => {
  const out: SerializedOhosMenuItem[] = []
  for (const mi of menuItems) {
    if (mi.visible === false) continue
    if (mi.type === 'separator') {
      out.push({
        id: `sep-${nextItemId++}`,
        type: 'separator',
        enabled: false,
        checked: false
      })
      continue
    }
    const id = `omi-${nextItemId++}`
    const subItems = mi.submenu?.items
      ? serializeMenuItems(mi.submenu.items, itemMap)
      : undefined
    if (!subItems) {
      itemMap.set(id, mi)
    }
    out.push({
      id,
      label: mi.label ? mi.label.replace(/&([A-Za-z0-9])/g, '$1') : '',
      type: subItems ? 'submenu' : ((mi.type || 'normal') as SerializedOhosMenuItem['type']),
      enabled: mi.enabled !== false,
      checked: !!mi.checked,
      accelerator: mi.accelerator || undefined,
      submenu: subItems
    })
  }
  return out
}

const settlePopup = (requestId: number): ActiveOhosPopup | null => {
  const entry = activePopups.get(requestId)
  if (!entry || entry.settled) return null
  entry.settled = true
  activePopups.delete(requestId)
  try {
    entry.menu.emit('menu-will-close', { sender: entry.menu })
  } catch {
    /* ignore */
  }
  return entry
}

export const installOhosMenuHook = (): void => {
  if (installed || !isHarmonyOS()) return
  installed = true

  ipcMain.on(
    'mt::ohos-menu::select',
    (_event, payload: { requestId?: number; itemId?: string } | undefined) => {
      const requestId = payload?.requestId
      const itemId = payload?.itemId
      if (!requestId || !itemId) return
      const entry = settlePopup(requestId)
      if (!entry) return
      const menuItem = entry.items.get(itemId)
      try {
        if (menuItem && menuItem.enabled !== false && typeof menuItem.click === 'function') {
          const fakeEvent = {
            ctrlKey: false,
            metaKey: false,
            shiftKey: false,
            altKey: false,
            triggeredByAccelerator: false
          } as unknown as Electron.KeyboardEvent
          menuItem.click(menuItem, entry.win, fakeEvent)
        }
      } finally {
        try {
          entry.callback?.()
        } catch {
          /* ignore */
        }
      }
    }
  )

  ipcMain.on('mt::ohos-menu::close', (_event, payload: { requestId?: number } | undefined) => {
    const requestId = payload?.requestId
    if (!requestId) return
    const entry = settlePopup(requestId)
    if (!entry) return
    try {
      entry.callback?.()
    } catch {
      /* ignore */
    }
  })

  const proto = Menu.prototype as unknown as {
    popup: (options?: PopupOptions) => void
  }
  const origPopup = proto.popup

  proto.popup = function ohosPopup(this: Menu, options?: PopupOptions): void {
    const targetWin =
      options?.window || BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0]
    if (!targetWin || targetWin.isDestroyed() || targetWin.webContents.isDestroyed()) {
      origPopup.call(this, options)
      return
    }

    // Cancel any previous open popup cleanly
    for (const [oldId] of Array.from(activePopups.entries())) {
      const prev = settlePopup(oldId)
      try {
        prev?.callback?.()
      } catch {
        /* ignore */
      }
    }

    const requestId = nextReqId++
    const itemMap = new Map<string, MenuItem>()
    const template = serializeMenuItems(this.items || [], itemMap)
    if (template.length === 0) {
      options?.callback?.()
      return
    }

    let x = typeof options?.x === 'number' && Number.isFinite(options.x) ? options.x : -1
    let y = typeof options?.y === 'number' && Number.isFinite(options.y) ? options.y : -1
    if (x < 0 || y < 0) {
      try {
        const pt = screen.getCursorScreenPoint()
        const bounds = targetWin.getContentBounds()
        x = Math.max(8, pt.x - bounds.x)
        y = Math.max(8, pt.y - bounds.y)
      } catch {
        x = 64
        y = 64
      }
    }

    activePopups.set(requestId, {
      menu: this,
      win: targetWin,
      items: itemMap,
      callback: options?.callback,
      settled: false
    })

    targetWin.webContents.send('mt::ohos-menu::show', {
      requestId,
      template,
      x,
      y
    })
  }
}
