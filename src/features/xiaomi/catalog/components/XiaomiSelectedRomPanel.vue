<script setup lang="ts">
import type { XiaomiFastbootRomDetails } from '../../rom-details/types'
import type { XiaomiFastbootRom } from '../types'

defineProps<{
  rom: XiaomiFastbootRom
  deviceDisplayName: string
  loadingDetails?: boolean
  details?: XiaomiFastbootRomDetails | null
  detailsError?: string | null
}>()

defineEmits<{
  readDetails: []
}>()
</script>

<template>
  <aside class="border-brand-primary rounded-3xl border-2 bg-white p-6 shadow-sm dark:bg-white/5">
    <p class="text-brand-primary text-sm font-medium">已選 ROM</p>
    <h2 class="mt-1 font-mono text-xl font-medium break-all">{{ rom.version }}</h2>
    <dl class="mt-5 grid grid-cols-2 gap-4 text-sm sm:grid-cols-3 lg:grid-cols-6">
      <div>
        <dt class="text-black/50 dark:text-white/50">裝置</dt>
        <dd class="mt-1 font-medium">{{ deviceDisplayName }}</dd>
      </div>
      <div>
        <dt class="text-black/50 dark:text-white/50">地區</dt>
        <dd class="mt-1 font-medium">{{ rom.region }}</dd>
      </div>
      <div>
        <dt class="text-black/50 dark:text-white/50">版本</dt>
        <dd class="mt-1 font-mono">{{ rom.version }}</dd>
      </div>
      <div>
        <dt class="text-black/50 dark:text-white/50">Android</dt>
        <dd class="mt-1">{{ rom.androidVersion ?? '—' }}</dd>
      </div>
      <div>
        <dt class="text-black/50 dark:text-white/50">日期</dt>
        <dd class="mt-1">{{ rom.releaseDate ?? '未知' }}</dd>
      </div>
      <div>
        <dt class="text-black/50 dark:text-white/50">大小</dt>
        <dd class="mt-1">{{ rom.sizeText ?? '—' }}</dd>
      </div>
    </dl>
    <button
      class="bg-brand-primary mt-5 rounded-xl px-5 py-2.5 text-sm font-medium text-white disabled:opacity-60"
      :disabled="loadingDetails"
      type="button"
      @click="$emit('readDetails')"
    >
      {{ loadingDetails ? '讀取中…' : '讀取 ROM 詳細資料' }}
    </button>

    <p
      v-if="detailsError"
      class="mt-4 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-800 dark:bg-red-950 dark:text-red-100"
      role="alert"
    >
      {{ detailsError }}
    </p>

    <section v-if="details" class="mt-6 border-t border-black/10 pt-5 dark:border-white/10">
      <h3 class="font-medium">Fastboot TGZ 詳細資料</h3>
      <dl class="mt-3 grid gap-3 text-sm sm:grid-cols-2">
        <div>
          <dt class="text-black/50 dark:text-white/50">檔名</dt>
          <dd class="mt-1 font-mono text-xs break-all">{{ details.filename }}</dd>
        </div>
        <div>
          <dt class="text-black/50 dark:text-white/50">MD5</dt>
          <dd class="mt-1 font-mono text-xs break-all">{{ details.md5 ?? '上游未提供' }}</dd>
        </div>
      </dl>
      <p
        v-if="!details.md5"
        class="mt-4 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100"
      >
        此歷史版本有官方 TGZ 下載連結，但上游 MD5 為
        Unknown。可以下載與預覽內容，無法完成刷寫前的可信校驗。
      </p>
      <div v-if="details.changelog" class="mt-4">
        <p class="text-sm text-black/50 dark:text-white/50">Changelog</p>
        <p class="mt-1 text-sm whitespace-pre-line">{{ details.changelog }}</p>
      </div>
    </section>
  </aside>
</template>
