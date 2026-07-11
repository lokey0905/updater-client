<script setup lang="ts">
import { computed } from 'vue'

import type { XiaomiFastbootRom, XiaomiOperatingSystem } from '../types'
import XiaomiRomCatalogTable from './XiaomiRomCatalogTable.vue'

const props = defineProps<{
  operatingSystem: XiaomiOperatingSystem
  roms: XiaomiFastbootRom[]
}>()

const deviceGroups = computed(() => {
  const groups = new Map<string, XiaomiFastbootRom[]>()
  for (const rom of props.roms) {
    const group = groups.get(rom.deviceName) ?? []
    group.push(rom)
    groups.set(rom.deviceName, group)
  }
  return [...groups.entries()].map(([deviceName, roms]) => ({ deviceName, roms }))
})
</script>

<template>
  <section v-if="roms.length" class="space-y-5">
    <div class="flex items-center gap-3">
      <h2 class="text-2xl font-medium">{{ operatingSystem }}</h2>
      <span
        class="bg-brand-light text-brand-dark dark:bg-brand-dark dark:text-brand-light rounded-full px-3 py-1 text-sm font-medium"
      >
        {{ roms.length }} 筆
      </span>
    </div>

    <section v-for="group in deviceGroups" :key="group.deviceName" class="space-y-3">
      <h3 class="text-base font-medium text-black/70 dark:text-white/70">
        {{ group.deviceName }}
      </h3>
      <XiaomiRomCatalogTable :roms="group.roms" />
    </section>
  </section>
</template>
