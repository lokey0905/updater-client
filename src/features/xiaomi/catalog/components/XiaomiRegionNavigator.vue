<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import type { XiaomiRegionFilter, XiaomiRegionTabItem } from '../services/romBrowserService'

const props = defineProps<{
  modelValue: XiaomiRegionFilter
  tabs: XiaomiRegionTabItem[]
}>()

const emit = defineEmits<{
  'update:modelValue': [value: XiaomiRegionFilter]
}>()

const scroller = ref<HTMLElement | null>(null)
const isOverflowing = ref(false)
const canScrollLeft = ref(false)
const canScrollRight = ref(false)
let resizeObserver: ResizeObserver | null = null

function updateOverflow(): void {
  const element = scroller.value
  if (!element) return
  isOverflowing.value = element.scrollWidth > element.clientWidth + 1
  canScrollLeft.value = element.scrollLeft > 1
  canScrollRight.value = element.scrollLeft + element.clientWidth < element.scrollWidth - 1
}

function scroll(direction: -1 | 1): void {
  scroller.value?.scrollBy({
    left: direction * Math.max(240, scroller.value.clientWidth * 0.7),
    behavior: 'smooth'
  })
}

function onWheel(event: WheelEvent): void {
  if (!isOverflowing.value || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return
  event.preventDefault()
  scroller.value?.scrollBy({ left: event.deltaY })
}

watch(
  () => props.tabs,
  async () => {
    await nextTick()
    updateOverflow()
  }
)

onMounted(() => {
  resizeObserver = new ResizeObserver(updateOverflow)
  if (scroller.value) resizeObserver.observe(scroller.value)
  updateOverflow()
})

onBeforeUnmount(() => resizeObserver?.disconnect())
</script>

<template>
  <section aria-labelledby="xiaomi-region-heading">
    <h2
      id="xiaomi-region-heading"
      class="mb-3 text-sm font-medium text-black/60 dark:text-white/60"
    >
      地區
    </h2>
    <div class="flex items-center gap-2">
      <button
        v-if="isOverflowing"
        aria-label="向左捲動地區"
        class="shrink-0 rounded-full border border-black/10 p-2 disabled:opacity-25 dark:border-white/15"
        :disabled="!canScrollLeft"
        type="button"
        @click="scroll(-1)"
      >
        ‹
      </button>
      <div
        ref="scroller"
        class="flex min-w-0 flex-1 snap-x snap-mandatory [scrollbar-width:thin] gap-2 overflow-x-auto pb-2"
        @scroll.passive="updateOverflow"
        @wheel="onWheel"
      >
        <button
          v-for="tab in tabs"
          :key="tab.key"
          class="shrink-0 snap-start rounded-full border px-4 py-2 text-sm font-medium transition"
          :class="
            modelValue === tab.key
              ? 'border-brand-primary bg-brand-primary text-white'
              : 'hover:border-brand-primary border-black/10 bg-white dark:border-white/15 dark:bg-white/5'
          "
          type="button"
          @click="emit('update:modelValue', tab.key)"
        >
          {{ tab.label }}
          <span class="ml-1 opacity-70">{{ tab.count }}</span>
        </button>
      </div>
      <button
        v-if="isOverflowing"
        aria-label="向右捲動地區"
        class="shrink-0 rounded-full border border-black/10 p-2 disabled:opacity-25 dark:border-white/15"
        :disabled="!canScrollRight"
        type="button"
        @click="scroll(1)"
      >
        ›
      </button>
    </div>
  </section>
</template>
