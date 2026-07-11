<script setup lang="ts">
import { computed, ref } from 'vue'

import type { DownloadProgress } from '@/core/download/DownloadProgress'
import type { DownloadResult } from '@/core/download/DownloadService'

import type { XiaomiFastbootRomDetails } from '../types'
import { isXiaomiDownloadMirror } from '../utils/romDownloadSafety'

const props = defineProps<{
  details: XiaomiFastbootRomDetails
  progress: DownloadProgress
  result: DownloadResult | null
  errorMessage: string | null
  showCorsFallback: boolean
  localFile: File | null
}>()

const emit = defineEmits<{
  download: [mirrorId: string]
  selectLocal: [file: File]
  cancel: []
}>()

const fileInput = ref<HTMLInputElement | null>(null)
const downloadMirror = computed(() => props.details.mirrors.find(isXiaomiDownloadMirror) ?? null)
const isBusy = computed(() =>
  ['choosing-destination', 'downloading', 'verifying'].includes(props.progress.phase)
)

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = -1
  do {
    value /= 1024
    unit += 1
  } while (value >= 1024 && unit < units.length - 1)
  return `${value.toFixed(value >= 10 ? 1 : 2)} ${units[unit]}`
}

function onFileSelected(event: Event): void {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (file) emit('selectLocal', file)
  input.value = ''
}
</script>

<template>
  <section
    class="rounded-3xl border border-black/10 bg-white p-6 shadow-sm dark:border-white/10 dark:bg-white/5"
  >
    <h2 class="text-xl font-medium">取得 Fastboot TGZ</h2>
    <p class="mt-2 text-sm text-black/55 dark:text-white/55">
      下載會直接串流寫入你選擇的檔案，不會把整個 ROM 放進記憶體。上游有提供 MD5 時會在完成前驗證。
    </p>

    <p class="mt-4 font-mono text-sm text-black/55 dark:text-white/55">bn.d.miui.com</p>

    <div class="mt-4 flex flex-wrap gap-3">
      <button
        class="bg-brand-primary rounded-xl px-5 py-2.5 text-sm font-medium text-white disabled:opacity-60"
        :disabled="isBusy || !downloadMirror"
        type="button"
        @click="downloadMirror && emit('download', downloadMirror.id)"
      >
        {{ details.md5 ? '下載並驗證 TGZ' : '下載 TGZ' }}
      </button>
      <button
        class="rounded-xl border border-black/15 px-5 py-2.5 text-sm font-medium dark:border-white/20"
        type="button"
        @click="fileInput?.click()"
      >
        選擇本機 TGZ
      </button>
      <button
        v-if="isBusy"
        class="rounded-xl px-4 py-2.5 text-sm underline"
        type="button"
        @click="emit('cancel')"
      >
        取消
      </button>
      <input
        ref="fileInput"
        accept=".tgz,application/gzip"
        class="hidden"
        type="file"
        @change="onFileSelected"
      />
    </div>

    <p
      v-if="!downloadMirror"
      class="mt-4 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100"
    >
      此版本沒有 bn.d.miui.com 下載連結，請改用「選擇本機 TGZ」。
    </p>

    <div v-if="progress.phase !== 'idle'" class="mt-5" aria-live="polite">
      <div class="h-2 overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
        <div
          class="bg-brand-primary h-full rounded-full transition-[width]"
          :class="progress.percent === null && isBusy ? 'w-1/3 animate-pulse' : ''"
          :style="progress.percent === null ? undefined : { width: `${progress.percent}%` }"
        ></div>
      </div>
      <p class="mt-2 text-sm text-black/60 dark:text-white/60">
        <template v-if="progress.phase === 'choosing-destination'">請選擇 TGZ 儲存位置…</template>
        <template v-else-if="progress.phase === 'downloading'">
          已下載 {{ formatBytes(progress.bytesReceived)
          }}<template v-if="progress.totalBytes">
            / {{ formatBytes(progress.totalBytes) }}</template
          >
        </template>
        <template v-else-if="progress.phase === 'verifying'">
          {{ details.md5 ? '正在比對 MD5…' : '正在計算檔案 MD5…' }}
        </template>
        <template v-else-if="progress.phase === 'completed'">
          {{ details.md5 ? '下載與 MD5 驗證完成。' : '下載完成；上游未提供 MD5。' }}
        </template>
        <template v-else-if="progress.phase === 'local-ready'"
          >已選擇本機 TGZ，尚未解析或刷入。</template
        >
        <template v-else-if="progress.phase === 'cancelled'">下載已取消。</template>
      </p>
    </div>

    <p
      v-if="result"
      class="mt-4 rounded-xl px-4 py-3 text-sm"
      :class="
        result.checksumVerified
          ? 'bg-green-50 text-green-900 dark:bg-green-950 dark:text-green-100'
          : 'bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-100'
      "
    >
      {{ result.filename }} 已完成；計算 MD5：<span class="font-mono">{{ result.md5 }}</span>
      <span v-if="!result.checksumVerified">（上游沒有校驗值，未比對）</span>
    </p>
    <p
      v-if="!details.md5"
      class="mt-4 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100"
    >
      提醒：此版本可以下載，但缺少可信的上游 MD5，因此不會開放實際 Fastboot 刷寫。
    </p>
    <p
      v-if="localFile"
      class="mt-4 rounded-xl bg-blue-50 px-4 py-3 text-sm text-blue-900 dark:bg-blue-950 dark:text-blue-100"
    >
      本機檔案：{{ localFile.name }}（{{ formatBytes(localFile.size) }}）
    </p>
    <p
      v-if="errorMessage"
      class="mt-4 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-900 dark:bg-red-950 dark:text-red-100"
      role="alert"
    >
      {{ errorMessage }}
    </p>

    <div
      v-if="showCorsFallback && downloadMirror"
      class="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100"
    >
      <p class="font-medium">此下載站不允許網頁直接讀取 ROM。</p>
      <ol class="mt-2 list-decimal space-y-1 pl-5">
        <li>在新分頁下載官方 TGZ</li>
        <li>下載完成後按「選擇本機 TGZ」</li>
      </ol>
      <div class="mt-3 flex flex-wrap gap-3">
        <a
          class="rounded-lg bg-amber-900 px-4 py-2 font-medium text-white"
          :href="downloadMirror.url"
          rel="noopener noreferrer"
          target="_blank"
        >
          開啟官方下載
        </a>
        <button
          class="rounded-lg border border-current px-4 py-2 font-medium"
          type="button"
          @click="fileInput?.click()"
        >
          選擇本機 TGZ
        </button>
      </div>
    </div>
  </section>
</template>
