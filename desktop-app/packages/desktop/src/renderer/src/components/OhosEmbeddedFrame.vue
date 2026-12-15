<template>
  <div v-if="isOhos" class="ohos-embedded-host">
    <iframe
      v-for="frame in matchingFrames"
      :key="frame.viewId"
      :ref="(el) => bindRef(frame.viewId, el as HTMLIFrameElement | null)"
      :class="['ohos-embedded-iframe', { 'is-hidden': !frame.visible }]"
      :src="frame.srcdoc ? undefined : frame.url"
      :srcdoc="frame.srcdoc"
      allowtransparency="true"
      @load="onFrameLoad(frame.viewId)"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount } from 'vue'
import {
  getOhosFramesByKind,
  markFrameLoaded,
  registerFrameElement,
  type OhosEmbeddedKind
} from '@/ohos/ohosFrameStore'

const props = defineProps<{
  kind: OhosEmbeddedKind
}>()

const plat = String(window.electron?.process?.platform || '')
const isOhos = plat === 'ohos' || plat === 'openharmony'
const localRefs = new Map<number, HTMLIFrameElement>()

const matchingFrames = computed(() => getOhosFramesByKind(props.kind))

const bindRef = (viewId: number, el: HTMLIFrameElement | null): void => {
  if (el) {
    localRefs.set(viewId, el)
    registerFrameElement(viewId, el)
  } else {
    localRefs.delete(viewId)
    registerFrameElement(viewId, null)
  }
}

const onFrameLoad = (viewId: number): void => {
  const el = localRefs.get(viewId) ?? null
  markFrameLoaded(viewId, el)
}

onBeforeUnmount(() => {
  for (const viewId of localRefs.keys()) {
    registerFrameElement(viewId, null)
  }
  localRefs.clear()
})
</script>

<style scoped>
.ohos-embedded-host {
  position: relative;
  width: 100%;
  height: 100%;
  background: var(--editorBgColor);
}

.ohos-embedded-iframe {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border: 0;
  display: block;
  background: var(--editorBgColor);
  visibility: visible;
  pointer-events: auto;
  z-index: 1;
}

.ohos-embedded-iframe.is-hidden {
  visibility: hidden;
  pointer-events: none;
  z-index: 0;
}
</style>
