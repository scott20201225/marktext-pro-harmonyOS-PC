<template>
  <teleport to="body">
    <div
      v-if="visible"
      class="ohos-context-menu-backdrop"
      @mousemove="onBackdropMouseMove"
      @mousedown.self="dismiss"
      @click.self.stop="dismiss"
      @contextmenu.prevent="dismiss"
    >
      <div
        v-for="(panel, depth) in menuPanels"
        :key="`panel-${depth}`"
        :ref="(el) => setPanelRef(depth, el as HTMLElement | null)"
        class="ohos-context-menu-panel"
        :style="{ left: `${panel.x}px`, top: `${panel.y}px` }"
        @mouseenter="onPanelEnter(depth)"
        @mousedown.stop
        @click.stop
      >
        <template v-for="item in panel.items" :key="item.id">
          <div v-if="item.type === 'separator'" class="ohos-context-menu-sep" />
          <div
            v-else
            class="ohos-context-menu-item"
            :class="{
              disabled: !item.enabled,
              active: activeSubPath[depth] === item.id && !!item.submenu?.length
            }"
            @mouseenter="onItemHover(depth, item, $event)"
            @click.stop="onItemClick(depth, item, $event)"
          >
            <span class="ohos-menu-check">{{ item.checked ? '✓' : '' }}</span>
            <span class="ohos-menu-label">{{ item.label }}</span>
            <span v-if="item.submenu?.length" class="ohos-menu-arrow">›</span>
            <span v-else-if="item.accelerator" class="ohos-menu-accel">{{ formatAccel(item.accelerator) }}</span>
          </div>
        </template>
      </div>
    </div>
  </teleport>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'

interface OhosMenuItem {
  id: string
  label?: string
  type: 'normal' | 'separator' | 'submenu' | 'checkbox' | 'radio'
  enabled: boolean
  checked: boolean
  accelerator?: string
  submenu?: OhosMenuItem[]
}

interface OhosMenuPayload {
  requestId: number
  template: OhosMenuItem[]
  x: number
  y: number
}

interface MenuPanelState {
  items: OhosMenuItem[]
  x: number
  y: number
}

const visible = ref(false)
const requestId = ref(0)
const menuPanels = ref<MenuPanelState[]>([])
const activeSubPath = ref<string[]>([])
const panelEls = new Map<number, HTMLElement>()
let hoverSwitchTimer: ReturnType<typeof setTimeout> | null = null
let hoverSeq = 0
let lastPointer: { x: number; y: number } | null = null
let prevPointer: { x: number; y: number } | null = null

const clearHoverSwitchTimer = (): void => {
  if (hoverSwitchTimer !== null) {
    clearTimeout(hoverSwitchTimer)
    hoverSwitchTimer = null
  }
}

const onBackdropMouseMove = (ev: MouseEvent): void => {
  if (!lastPointer || Math.hypot(ev.clientX - lastPointer.x, ev.clientY - lastPointer.y) >= 2) {
    prevPointer = lastPointer
    lastPointer = { x: ev.clientX, y: ev.clientY }
  }
}

const sign2d = (
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  p3: { x: number; y: number }
): number => (p1.x - p3.x) * (p2.y - p3.y) - (p2.x - p3.x) * (p1.y - p3.y)

/**
 * Check whether the pointer trajectory is heading into the open submenu at `depth + 1`
 * (directional Safe-Triangle) so diagonal mouse movement does not flip sibling submenus.
 */
const isAimingAtChildPanel = (depth: number, ev: MouseEvent): boolean => {
  const childEl = panelEls.get(depth + 1)
  if (!childEl || !prevPointer) return false
  const rect = childEl.getBoundingClientRect()
  const pt = { x: ev.clientX, y: ev.clientY }
  const origin = prevPointer
  // Only guard when cursor moved horizontally toward the child panel
  const childIsRight = rect.left >= origin.x - 12
  if (childIsRight && pt.x < origin.x - 2) return false
  if (!childIsRight && pt.x > origin.x + 2) return false

  const targetX = childIsRight ? rect.left : rect.right
  const cornerTop = { x: targetX, y: rect.top - 18 }
  const cornerBottom = { x: targetX, y: rect.bottom + 18 }

  const d1 = sign2d(pt, origin, cornerTop)
  const d2 = sign2d(pt, cornerTop, cornerBottom)
  const d3 = sign2d(pt, cornerBottom, origin)
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0
  return !(hasNeg && hasPos)
}

const onPanelEnter = (depth: number): void => {
  if (depth > 0) {
    // Entering an open child submenu cancels any pending sibling switch triggered along the path.
    clearHoverSwitchTimer()
  }
}

const setPanelRef = (depth: number, el: HTMLElement | null): void => {
  if (el) {
    panelEls.set(depth, el)
  } else {
    panelEls.delete(depth)
  }
}

const formatAccel = (accel: string): string =>
  accel.replace(/CmdOrCtrl/gi, 'Ctrl').replace(/CommandOrControl/gi, 'Ctrl')

const send = (channel: string, payload: unknown): void => {
  try {
    ;(window.electron?.ipcRenderer?.send as (ch: string, ...args: unknown[]) => void)?.(
      channel,
      payload
    )
  } catch {
    /* ignore */
  }
}

const dismiss = (): void => {
  clearHoverSwitchTimer()
  hoverSeq++
  lastPointer = null
  prevPointer = null
  if (!visible.value) return
  const rid = requestId.value
  visible.value = false
  activeSubPath.value = []
  menuPanels.value = []
  panelEls.clear()
  send('mt::ohos-menu::close', { requestId: rid })
}

const openSubmenuAt = async (depth: number, item: OhosMenuItem, targetEl: HTMLElement | null): Promise<void> => {
  const seq = ++hoverSeq
  const subItems = item.submenu
  if (!subItems?.length || !item.enabled) {
    activeSubPath.value = activeSubPath.value.slice(0, depth)
    menuPanels.value = menuPanels.value.slice(0, depth + 1)
    return
  }

  const nextPath = activeSubPath.value.slice(0, depth)
  nextPath[depth] = item.id
  activeSubPath.value = nextPath

  const parentPanelRect = panelEls.get(depth)?.getBoundingClientRect()
  const itemRect = targetEl?.getBoundingClientRect()
  const initX = itemRect ? itemRect.right - 2 : (parentPanelRect ? parentPanelRect.right - 2 : 120)
  const initY = itemRect ? itemRect.top - 4 : (parentPanelRect ? parentPanelRect.top : 40)

  const nextPanels = menuPanels.value.slice(0, depth + 1)
  nextPanels.push({
    items: subItems,
    x: initX,
    y: initY
  })
  menuPanels.value = nextPanels

  await nextTick()
  if (seq !== hoverSeq || !visible.value) return
  const childEl = panelEls.get(depth + 1)
  if (!childEl || !menuPanels.value[depth + 1]) return

  const rect = childEl.getBoundingClientRect()
  let clampedX = initX
  if (clampedX + rect.width > window.innerWidth - 10) {
    const leftAnchor = (parentPanelRect?.left ?? itemRect?.left ?? initX) - rect.width + 2
    clampedX = Math.max(8, leftAnchor)
  }
  const maxY = Math.max(8, window.innerHeight - rect.height - 10)
  const clampedY = Math.max(8, Math.min(initY, maxY))
  menuPanels.value[depth + 1] = {
    ...menuPanels.value[depth + 1],
    x: clampedX,
    y: clampedY
  }
}

const onItemHover = (depth: number, item: OhosMenuItem, ev: MouseEvent): void => {
  clearHoverSwitchTimer()
  if (activeSubPath.value[depth] === item.id && menuPanels.value.length > depth + 1) {
    return
  }
  const targetEl = ev.currentTarget as HTMLElement | null
  const hasOpenChild = menuPanels.value.length > depth + 1
  if (hasOpenChild) {
    const delayMs = isAimingAtChildPanel(depth, ev) ? 260 : 140
    hoverSwitchTimer = setTimeout(() => {
      hoverSwitchTimer = null
      void openSubmenuAt(depth, item, targetEl)
    }, delayMs)
    return
  }
  void openSubmenuAt(depth, item, targetEl)
}

const onItemClick = (depth: number, item: OhosMenuItem, ev: MouseEvent): void => {
  clearHoverSwitchTimer()
  if (!item.enabled) return
  if (item.submenu?.length) {
    void openSubmenuAt(depth, item, ev.currentTarget as HTMLElement | null)
    return
  }
  hoverSeq++
  lastPointer = null
  prevPointer = null
  const rid = requestId.value
  visible.value = false
  activeSubPath.value = []
  menuPanels.value = []
  panelEls.clear()
  send('mt::ohos-menu::select', { requestId: rid, itemId: item.id })
}

const onKeyDown = (ev: KeyboardEvent): void => {
  if (visible.value && ev.key === 'Escape') {
    ev.preventDefault()
    ev.stopPropagation()
    dismiss()
  }
}

let offShow: (() => void) | null = null

onMounted(() => {
  const onFn = window.electron?.ipcRenderer?.on as
    | ((ch: string, cb: (_e: unknown, payload: OhosMenuPayload) => void) => () => void)
    | undefined
  if (onFn) {
    offShow = onFn('mt::ohos-menu::show', async (_e, payload: OhosMenuPayload) => {
      requestId.value = payload.requestId
      activeSubPath.value = []
      const initX = Math.max(8, payload.x || 16)
      const initY = Math.max(8, payload.y || 16)
      menuPanels.value = [{
        items: payload.template || [],
        x: initX,
        y: initY
      }]
      visible.value = true
      await nextTick()
      const el = panelEls.get(0)
      if (el && menuPanels.value[0]) {
        const rect = el.getBoundingClientRect()
        const maxX = Math.max(8, window.innerWidth - rect.width - 10)
        const maxY = Math.max(8, window.innerHeight - rect.height - 10)
        menuPanels.value[0] = {
          ...menuPanels.value[0],
          x: Math.min(initX, maxX),
          y: Math.min(initY, maxY)
        }
      }
    })
  }
  window.addEventListener('keydown', onKeyDown, true)
})

onBeforeUnmount(() => {
  clearHoverSwitchTimer()
  offShow?.()
  window.removeEventListener('keydown', onKeyDown, true)
})
</script>

<style scoped>
.ohos-context-menu-backdrop {
  position: fixed;
  inset: 0;
  z-index: 99999;
  background: transparent;
}

.ohos-context-menu-panel {
  position: fixed;
  min-width: 196px;
  max-width: 300px;
  max-height: calc(100vh - 20px);
  overflow-y: auto;
  padding: 6px;
  border-radius: 10px;
  background: var(--floatBgColor);
  border: 1px solid var(--floatBorderColor);
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.35);
  color: var(--sideBarTitleColor, var(--editorColor));
  font-size: 13px;
  line-height: 1.4;
  user-select: none;
}

.ohos-context-menu-sep {
  height: 1px;
  margin: 5px 8px;
  background: var(--floatBorderColor, var(--tableBorderColor));
}

.ohos-context-menu-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 6px;
  cursor: pointer;
  color: var(--sideBarTitleColor, var(--editorColor));
}

.ohos-context-menu-item:hover:not(.disabled),
.ohos-context-menu-item.active:not(.disabled) {
  background: var(--floatHoverColor, var(--itemBgColor));
}

.ohos-context-menu-item.disabled {
  opacity: 0.4;
  cursor: default;
}

.ohos-menu-check {
  width: 14px;
  font-size: 12px;
  text-align: center;
  color: var(--themeColor, #409eff);
  flex-shrink: 0;
}

.ohos-menu-label {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ohos-menu-accel {
  margin-left: 16px;
  font-size: 11px;
  opacity: 0.6;
  flex-shrink: 0;
}

.ohos-menu-arrow {
  margin-left: 12px;
  font-size: 15px;
  opacity: 0.75;
  flex-shrink: 0;
}
</style>
