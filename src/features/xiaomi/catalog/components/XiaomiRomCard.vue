<script setup lang="ts">
import type { XiaomiFastbootRom } from '../types'

defineProps<{
  rom: XiaomiFastbootRom
  selected: boolean
}>()

defineEmits<{
  select: [romId: string]
}>()
</script>

<template>
  <article
    class="rounded-2xl border p-4 transition"
    :class="
      selected
        ? 'border-brand-primary bg-brand-light/50 dark:bg-brand-dark/40'
        : 'border-black/10 bg-white dark:border-white/10 dark:bg-white/5'
    "
  >
    <div class="flex items-start justify-between gap-3">
      <div>
        <div class="text-xs font-medium text-black/50 dark:text-white/50">
          {{ rom.operatingSystem }} · {{ rom.branch }}
        </div>
        <h3 class="mt-1 font-mono text-base font-medium break-all">{{ rom.version }}</h3>
      </div>
      <span class="rounded-full bg-black/5 px-2 py-1 text-xs dark:bg-white/10">
        {{ rom.region }}
      </span>
    </div>
    <dl class="mt-4 grid grid-cols-2 gap-3 text-sm">
      <div>
        <dt class="text-black/50 dark:text-white/50">Android</dt>
        <dd>{{ rom.androidVersion ?? '—' }}</dd>
      </div>
      <div>
        <dt class="text-black/50 dark:text-white/50">大小</dt>
        <dd>{{ rom.sizeText ?? '—' }}</dd>
      </div>
      <div>
        <dt class="text-black/50 dark:text-white/50">發布日期</dt>
        <dd>{{ rom.releaseDate ?? '未知' }}</dd>
      </div>
      <div>
        <dt class="text-black/50 dark:text-white/50">裝置</dt>
        <dd>{{ rom.deviceName }}</dd>
      </div>
    </dl>
    <button
      class="mt-4 w-full rounded-xl px-4 py-2 text-sm font-medium"
      :class="
        selected
          ? 'bg-brand-primary text-white'
          : 'bg-black/5 hover:bg-black/10 dark:bg-white/10 dark:hover:bg-white/15'
      "
      type="button"
      @click="$emit('select', rom.id)"
    >
      {{ selected ? '已選擇' : '選擇這個 ROM' }}
    </button>
  </article>
</template>
