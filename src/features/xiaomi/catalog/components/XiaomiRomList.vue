<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import type { XiaomiFastbootRom } from '../types'
import XiaomiRomCard from './XiaomiRomCard.vue'
import XiaomiRomTable from './XiaomiRomTable.vue'

const props = defineProps<{
  roms: XiaomiFastbootRom[]
  selectedRomId: string | null
}>()

defineEmits<{
  select: [romId: string]
}>()

const PAGE_SIZE = 20
const visibleCount = ref(PAGE_SIZE)
const visibleRoms = computed(() => props.roms.slice(0, visibleCount.value))

watch(
  () => props.roms,
  () => {
    visibleCount.value = PAGE_SIZE
  }
)
</script>

<template>
  <section aria-labelledby="xiaomi-rom-list-heading">
    <div class="mb-4">
      <h2 id="xiaomi-rom-list-heading" class="text-xl font-medium">ROM 版本</h2>
      <p class="mt-1 text-sm text-black/50 dark:text-white/50">共 {{ roms.length }} 個版本</p>
    </div>

    <div
      v-if="roms.length === 0"
      class="rounded-2xl border border-dashed border-black/15 p-8 text-center dark:border-white/15"
    >
      此地區與作業系統沒有可顯示的 Fastboot ROM。
    </div>
    <template v-else>
      <div class="grid gap-3 md:hidden">
        <XiaomiRomCard
          v-for="rom in visibleRoms"
          :key="rom.id"
          :rom="rom"
          :selected="rom.id === selectedRomId"
          @select="$emit('select', $event)"
        />
      </div>
      <div class="hidden md:block">
        <XiaomiRomTable
          :roms="visibleRoms"
          :selected-rom-id="selectedRomId"
          @select="$emit('select', $event)"
        />
      </div>

      <button
        v-if="visibleCount < roms.length"
        class="mx-auto mt-5 block rounded-xl border border-black/15 px-5 py-2.5 text-sm font-medium hover:bg-black/5 dark:border-white/20 dark:hover:bg-white/5"
        type="button"
        @click="visibleCount += PAGE_SIZE"
      >
        載入更多（尚有 {{ roms.length - visibleCount }} 筆）
      </button>
    </template>
  </section>
</template>
