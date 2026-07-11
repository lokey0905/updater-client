<script setup lang="ts">
import type { XiaomiCatalogSourceResult } from '../types'

defineProps<{
  source: XiaomiCatalogSourceResult
}>()

const labels: Record<XiaomiCatalogSourceResult['status'], string> = {
  success: '讀取成功',
  'not-found': '無此 Archive',
  failed: '讀取失敗'
}
</script>

<template>
  <div
    class="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-black/5 px-4 py-3 text-sm dark:bg-white/5"
  >
    <div>
      <span class="font-medium">{{ source.operatingSystem }}</span>
      <span class="ml-2 text-black/55 dark:text-white/55">{{ source.recordCount }} 筆</span>
    </div>
    <span
      class="rounded-full px-2.5 py-1 text-xs font-medium"
      :class="{
        'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200':
          source.status === 'success',
        'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200':
          source.status === 'not-found',
        'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200': source.status === 'failed'
      }"
      :title="source.errorMessage"
    >
      {{ labels[source.status] }}
    </span>
  </div>
</template>
