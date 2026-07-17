<script setup lang="ts">
import { computed, ref } from 'vue'

import type { DownloadProgress } from '@/core/download/DownloadProgress'
import type { DownloadResult } from '@/core/download/DownloadService'
import type { MirrorProbeState } from '../services/XiaomiStreamingMirrorSelector'

import type { XiaomiFastbootRomDetails } from '../types'
import {
  isXiaomiBrowserDownloadMirror,
  isXiaomiStreamingDownloadMirror
} from '../utils/romDownloadSafety'

const props = defineProps<{
  details: XiaomiFastbootRomDetails
  progress: DownloadProgress
  result: DownloadResult | null
  errorMessage: string | null
  showCorsFallback: boolean
  selectedStreamingHostname: string | null
  selectedMirrorResumable: boolean
  mirrorState: MirrorProbeState
  attemptedStreamingHostnames: string[]
  localFile: File | null
  workspaceSupported: boolean
  workspaceDirectoryName: string | null
  workspaceChoosing: boolean
}>()

const emit = defineEmits<{
  chooseWorkspace: []
  download: []
  selectLocal: [file: File]
  pause: []
  resume: []
  cancel: []
  continueSlow: []
  switchMirror: []
  browserFallback: []
}>()

const fileInput = ref<HTMLInputElement | null>(null)
const hasStreamingMirror = computed(() =>
  props.details.mirrors.some(isXiaomiStreamingDownloadMirror)
)
const browserDownloadMirror = computed(
  () => props.details.mirrors.find(isXiaomiBrowserDownloadMirror) ?? null
)
const isBusy = computed(() =>
  [
    'checking-source',
    'preparing-destination',
    'downloading',
    'paused',
    'switching-mirror',
    'verifying'
  ].includes(props.progress.phase)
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

function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '計算中…'
  const rounded = Math.max(0, Math.ceil(seconds))
  if (rounded < 60) return `約 ${rounded} 秒`
  if (rounded < 3600) return `約 ${Math.floor(rounded / 60)} 分 ${rounded % 60} 秒`
  return `約 ${Math.floor(rounded / 3600)} 小時 ${Math.floor((rounded % 3600) / 60)} 分`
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
      先選擇一次 ROM 工作目錄，之後下載會直接在該目錄建立 TGZ，不會每次要求另存位置，也不會把整個
      ROM 放進記憶體。下載完成後會自動進入 MD5、TGZ 與 FlashPlan 檢查流程。
    </p>

    <div class="mt-4 grid gap-2 text-sm text-black/55 sm:grid-cols-2 dark:text-white/55">
      <p>站內串流：優先 <span class="font-mono">cdnorg.d.miui.com</span></p>
      <p>瀏覽器下載：<span class="font-mono">bn.d.miui.com</span></p>
    </div>

    <div
      class="mt-4 flex flex-col gap-3 rounded-2xl border border-black/10 bg-black/[0.02] p-4 sm:flex-row sm:items-center sm:justify-between dark:border-white/10 dark:bg-white/[0.03]"
    >
      <div>
        <p class="text-sm font-medium">ROM 工作目錄</p>
        <p class="mt-1 text-sm text-black/55 dark:text-white/55">
          <template v-if="workspaceDirectoryName">
            已選擇：<span class="font-mono">{{ workspaceDirectoryName }}</span>
          </template>
          <template v-else-if="workspaceSupported"
            >尚未選擇；目錄只在目前瀏覽器工作階段使用。</template
          >
          <template v-else>目前瀏覽器不支援目錄寫入，仍可選擇已下載或本機 TGZ。</template>
        </p>
      </div>
      <button
        v-if="workspaceSupported"
        class="shrink-0 rounded-xl border border-black/15 px-4 py-2 text-sm font-medium disabled:opacity-50 dark:border-white/20"
        :disabled="workspaceChoosing || isBusy"
        type="button"
        @click="emit('chooseWorkspace')"
      >
        {{
          workspaceChoosing
            ? '正在開啟目錄…'
            : workspaceDirectoryName
              ? '更換工作目錄'
              : '選擇 ROM 工作目錄'
        }}
      </button>
    </div>

    <div class="mt-4 flex flex-wrap gap-3">
      <button
        class="bg-brand-primary rounded-xl px-5 py-2.5 text-sm font-medium text-white disabled:opacity-60"
        :disabled="isBusy || !hasStreamingMirror || !workspaceDirectoryName"
        type="button"
        @click="emit('download')"
      >
        {{ details.md5 ? '串流下載並驗證' : '串流下載 TGZ' }}
      </button>
      <a
        v-if="browserDownloadMirror"
        class="rounded-xl border border-black/15 px-5 py-2.5 text-sm font-medium hover:bg-black/5 dark:border-white/20 dark:hover:bg-white/5"
        :href="browserDownloadMirror.url"
        rel="noopener noreferrer"
        target="_blank"
      >
        使用瀏覽器下載
      </a>
      <button
        class="rounded-xl border border-black/15 px-5 py-2.5 text-sm font-medium dark:border-white/20"
        type="button"
        @click="fileInput?.click()"
      >
        選擇已下載／本機 TGZ
      </button>
      <button
        v-if="progress.phase === 'downloading' && selectedMirrorResumable"
        class="rounded-xl border border-black/15 px-4 py-2.5 text-sm font-medium dark:border-white/20"
        type="button"
        @click="emit('pause')"
      >
        暫停下載
      </button>
      <button
        v-else-if="progress.phase === 'paused'"
        class="bg-brand-primary rounded-xl px-4 py-2.5 text-sm font-medium text-white"
        type="button"
        @click="emit('resume')"
      >
        繼續下載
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

    <p class="mt-3 text-xs text-black/55 dark:text-white/55">
      Mirror 狀態：<span class="font-mono">{{ mirrorState }}</span>
      <template v-if="selectedStreamingHostname">
        · {{ selectedMirrorResumable ? '支援安全續傳' : '不支援 Range 續傳' }}
      </template>
    </p>

    <div
      v-if="progress.slowWarning"
      class="mt-4 rounded-2xl border border-orange-300 bg-orange-50 p-4 text-sm text-orange-950 dark:border-orange-700 dark:bg-orange-950 dark:text-orange-100"
      role="alert"
    >
      <p class="font-medium">目前站內串流速度持續偏低。</p>
      <p class="mt-1 text-xs opacity-80">
        目前約 {{ formatBytes(progress.slowWarning.speedBytesPerSecond) }}/s，預估剩餘
        {{ formatDuration(progress.slowWarning.etaSeconds) }}。這不代表已確認 CDN 限速。
      </p>
      <div class="mt-3 flex flex-wrap gap-2">
        <button
          class="rounded-lg border border-current px-3 py-2 font-medium"
          type="button"
          @click="emit('continueSlow')"
        >
          繼續下載
        </button>
        <button
          class="rounded-lg border border-current px-3 py-2 font-medium"
          type="button"
          @click="emit('switchMirror')"
        >
          改測其他站內來源並從頭下載
        </button>
        <a
          v-if="browserDownloadMirror"
          class="rounded-lg bg-orange-900 px-3 py-2 font-medium text-white"
          :href="browserDownloadMirror.url"
          rel="noopener noreferrer"
          target="_blank"
          @click="emit('browserFallback')"
        >
          改用瀏覽器下載
        </a>
      </div>
    </div>

    <p
      v-if="hasStreamingMirror || browserDownloadMirror"
      class="mt-3 text-xs leading-5 text-black/55 dark:text-white/55"
    >
      下載前會以 1 byte Range request 檢查此 ROM 可由網頁讀取的官方鏡像，真正下載仍使用單一 Range
      request 串流。若改用 bn.d.miui.com 的瀏覽器下載，完成後請選擇該 TGZ；本頁會在同一趟串流中計算
      MD5／SHA-256、建立 TGZ inventory 與 FlashPlan。
    </p>

    <p
      v-if="!hasStreamingMirror && !browserDownloadMirror"
      class="mt-4 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100"
    >
      此版本沒有可辨識的官方站內鏡像或 bn.d.miui.com 下載連結，請改用「選擇本機 TGZ」。
    </p>
    <p
      v-else-if="!hasStreamingMirror && browserDownloadMirror"
      class="mt-4 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100"
    >
      此版本沒有可辨識的站內串流連結，請使用 bn.d.miui.com 瀏覽器下載，完成後再選擇 TGZ。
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
        <template v-if="progress.phase === 'checking-source'"
          >正在檢查此 ROM 可用的站內下載來源…</template
        >
        <template v-else-if="progress.phase === 'preparing-destination'"
          >正在準備 ROM 工作目錄…</template
        >
        <template v-else-if="progress.phase === 'downloading'">
          已下載 {{ formatBytes(progress.bytesReceived)
          }}<template v-if="progress.totalBytes">
            / {{ formatBytes(progress.totalBytes) }}</template
          >
        </template>
        <template v-else-if="progress.phase === 'paused'">
          下載已暫停；已寫入 {{ formatBytes(progress.bytesReceived) }}。
        </template>
        <template v-else-if="progress.phase === 'switching-mirror'">
          正在清理未完成檔案並重新測試其他站內來源…
        </template>
        <template v-else-if="progress.phase === 'browser-fallback'">
          已切換為瀏覽器下載；完成後請選擇已下載的 TGZ。
        </template>
        <template v-else-if="progress.phase === 'verifying'">
          {{ details.md5 ? '正在背景計算並比對 MD5…' : '正在背景計算本機 MD5 與 SHA-256…' }}
        </template>
        <template v-else-if="progress.phase === 'completed'">
          {{
            details.md5
              ? '下載與 MD5 驗證完成，正在檢查 TGZ。'
              : '下載完成；上游未提供 MD5，正在檢查 TGZ。'
          }}
        </template>
        <template v-else-if="progress.phase === 'local-ready'"
          >已選擇本機 TGZ，正在進入檢查流程。</template
        >
        <template v-else-if="progress.phase === 'cancelled'">下載已取消。</template>
      </p>
      <div
        v-if="progress.phase === 'downloading' || progress.phase === 'paused'"
        class="mt-3 grid gap-2 text-sm sm:grid-cols-2"
      >
        <p class="rounded-xl bg-black/[0.03] px-4 py-3 dark:bg-white/[0.04]">
          <span class="block text-xs text-black/50 dark:text-white/50">目前速度</span>
          <span class="mt-1 block font-mono font-medium">
            {{
              progress.phase === 'paused'
                ? '0 B/s'
                : progress.speedBytesPerSecond
                  ? `${formatBytes(progress.speedBytesPerSecond)}/s`
                  : '計算中…'
            }}
          </span>
        </p>
        <p class="rounded-xl bg-black/[0.03] px-4 py-3 dark:bg-white/[0.04]">
          <span class="block text-xs text-black/50 dark:text-white/50">預估剩餘時間</span>
          <span class="mt-1 block font-mono font-medium">
            {{ progress.phase === 'paused' ? '已暫停' : formatDuration(progress.etaSeconds) }}
          </span>
        </p>
      </div>
    </div>

    <p
      v-if="selectedStreamingHostname"
      class="mt-3 rounded-xl bg-blue-50 px-4 py-3 text-sm text-blue-900 dark:bg-blue-950 dark:text-blue-100"
    >
      本次站內來源：<span class="font-mono">{{ selectedStreamingHostname }}</span>
      <span v-if="selectedStreamingHostname !== 'cdnorg.d.miui.com'"
        >。此替代鏡像可能有速度限制，下載進度仍會在本頁顯示。</span
      >
    </p>

    <p
      v-if="result"
      class="mt-4 rounded-xl px-4 py-3 text-sm"
      :class="
        result.integrityStatus === 'trusted-match'
          ? 'bg-green-50 text-green-900 dark:bg-green-950 dark:text-green-100'
          : result.integrityStatus === 'trusted-mismatch'
            ? 'bg-red-50 text-red-900 dark:bg-red-950 dark:text-red-100'
            : 'bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-100'
      "
    >
      <span class="block">{{ result.filename }}</span>
      <span class="mt-1 block break-all"
        >本機 MD5：<span class="font-mono">{{ result.calculatedMd5 }}</span></span
      >
      <span v-if="result.calculatedSha256" class="mt-1 block break-all"
        >本機 SHA-256：<span class="font-mono">{{ result.calculatedSha256 }}</span></span
      >
      <span v-else-if="result.integrityStatus === 'trusted-match'" class="mt-1 block">
        上游提供可信 MD5；本流程不另行計算 SHA-256。
      </span>
      <span v-if="result.integrityStatus === 'reference-unavailable'" class="mt-1 block">
        可信校驗值未提供；以上雜湊僅為本機計算，不代表官方驗證成功。
      </span>
      <span v-else-if="result.integrityStatus === 'trusted-mismatch'" class="mt-1 block">
        checksum mismatch，永久禁止刷寫且不能人工覆寫。
      </span>
    </p>
    <p
      v-if="!details.md5"
      class="mt-4 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100"
    >
      提醒：此版本可以下載與產生
      FlashPlan，但可信校驗值未提供。只有建置時明確啟用人工授權政策，且所有不可覆寫的預檢均通過後，才會顯示三重確認流程。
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
      v-if="showCorsFallback && browserDownloadMirror"
      class="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100"
    >
      <p class="font-medium">目前官方鏡像無法完成站內串流。</p>
      <p v-if="attemptedStreamingHostnames.length" class="mt-1 text-xs opacity-80">
        已檢查：{{ attemptedStreamingHostnames.join('、') }}
      </p>
      <ol class="mt-2 list-decimal space-y-1 pl-5">
        <li>在新分頁下載官方 TGZ</li>
        <li>下載完成後按「選擇已下載／本機 TGZ」</li>
      </ol>
      <div class="mt-3 flex flex-wrap gap-3">
        <a
          class="rounded-lg bg-amber-900 px-4 py-2 font-medium text-white"
          :href="browserDownloadMirror.url"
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
          選擇已下載／本機 TGZ
        </button>
      </div>
    </div>
  </section>
</template>
