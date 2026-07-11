<script setup lang="ts">
import type { XiaomiFastbootRom } from '../types'

defineProps<{
  roms: XiaomiFastbootRom[]
}>()
</script>

<template>
  <div class="overflow-x-auto rounded-2xl border border-black/10 dark:border-white/10">
    <table class="mb-0 min-w-[880px] text-left text-sm">
      <thead>
        <tr>
          <th scope="col">裝置／地區</th>
          <th scope="col">版本</th>
          <th scope="col">Android</th>
          <th scope="col">分支</th>
          <th scope="col">大小</th>
          <th scope="col">發布日期</th>
          <th scope="col">來源</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="rom in roms" :key="rom.id">
          <td class="font-medium">{{ rom.deviceName }}</td>
          <td class="font-mono text-xs sm:text-sm">{{ rom.version }}</td>
          <td>{{ rom.androidVersion ?? '—' }}</td>
          <td>{{ rom.branch }}</td>
          <td>{{ rom.sizeText ?? '—' }}</td>
          <td>{{ rom.releaseDate ?? '未知' }}</td>
          <td>
            <span class="whitespace-nowrap">XiaomiFirmwareUpdater</span>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
