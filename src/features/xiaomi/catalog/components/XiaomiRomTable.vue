<script setup lang="ts">
import type { XiaomiFastbootRom } from '../types'

defineProps<{
  roms: XiaomiFastbootRom[]
  selectedRomId: string | null
}>()

defineEmits<{
  select: [romId: string]
}>()
</script>

<template>
  <div class="overflow-x-auto rounded-2xl border border-black/10 dark:border-white/10">
    <table class="mb-0 min-w-[920px] text-left text-sm">
      <thead>
        <tr>
          <th scope="col">版本</th>
          <th scope="col">OS</th>
          <th scope="col">Android</th>
          <th scope="col">分支</th>
          <th scope="col">大小</th>
          <th scope="col">發布日期</th>
          <th scope="col"><span class="sr-only">選擇</span></th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="rom in roms"
          :key="rom.id"
          :class="
            rom.id === selectedRomId ? 'outline-brand-primary outline-2 -outline-offset-2' : ''
          "
        >
          <td class="font-mono font-medium">{{ rom.version }}</td>
          <td>{{ rom.operatingSystem }}</td>
          <td>{{ rom.androidVersion ?? '—' }}</td>
          <td>{{ rom.branch }}</td>
          <td>{{ rom.sizeText ?? '—' }}</td>
          <td>{{ rom.releaseDate ?? '未知' }}</td>
          <td class="text-right">
            <button
              class="rounded-lg px-3 py-2 text-sm font-medium"
              :class="
                rom.id === selectedRomId
                  ? 'bg-brand-primary text-white'
                  : 'bg-black/5 hover:bg-black/10 dark:bg-white/10 dark:hover:bg-white/15'
              "
              type="button"
              @click="$emit('select', rom.id)"
            >
              {{ rom.id === selectedRomId ? '已選擇' : '選擇這個 ROM' }}
            </button>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
