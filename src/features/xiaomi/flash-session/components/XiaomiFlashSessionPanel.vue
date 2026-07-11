<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onBeforeUnmount, ref, watch } from 'vue'

import type { XiaomiFlashOperation, XiaomiFlashPlan } from '../../flash-plan/types'
import type { XiaomiExtractionDirectoryHandle } from '../../package/services/XiaomiImageExtractor'
import type { XiaomiPackageInspection } from '../../package/types'
import { useXiaomiFlashSessionStore } from '../stores/xiaomiFlashSession'

interface WindowWithDirectoryPicker extends Window {
  showDirectoryPicker?: () => Promise<XiaomiExtractionDirectoryHandle>
}

const props = defineProps<{
  codename: string
  expectedMd5: string
  inspection: XiaomiPackageInspection
  plan: XiaomiFlashPlan
  sourceFile: File
}>()

const store = useXiaomiFlashSessionStore()
const { state, md5Progress, extractionProgress, preflight, execution, logs, errorMessage } =
  storeToRefs(store)
const startConfirmed = ref(false)
const lockCodename = ref('')
const lockConfirmed = ref(false)
const localError = ref<string | null>(null)

const canCancel = computed(() =>
  ['inspecting', 'extracting', 'flashing', 'waiting-reconnect'].includes(state.value)
)

function operationLabel(operation: XiaomiFlashOperation | null): string {
  if (!operation) return '尚未開始'
  if ('partition' in operation) return `${operation.type} ${operation.partition}`
  if (operation.type === 'reboot') return `reboot ${operation.target}`
  return operation.type
}

function formatElapsed(milliseconds: number): string {
  const seconds = Math.floor(milliseconds / 1000)
  const minutes = Math.floor(seconds / 60)
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`
}

function verifyPackage(): void {
  localError.value = null
  void store.verifyPackage(props.sourceFile, props.expectedMd5, props.codename)
}

async function chooseDirectoryAndExtract(): Promise<void> {
  localError.value = null
  const picker = (window as WindowWithDirectoryPicker).showDirectoryPicker
  if (!picker) {
    localError.value = '此瀏覽器不支援選擇暫存目錄，無法安全提取大型映像。'
    return
  }
  try {
    const directory = await picker.call(window)
    await store.extractImages(props.inspection, props.plan, directory)
  } catch (error: unknown) {
    if (!(error instanceof DOMException && error.name === 'AbortError')) {
      localError.value = error instanceof Error ? error.message : '無法開啟暫存目錄。'
    }
  }
}

function exportLogs(): void {
  const url = URL.createObjectURL(store.exportLogs(false))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `xiaomi-fastboot-${props.codename}-${new Date().toISOString()}.json`
  anchor.click()
  URL.revokeObjectURL(url)
}

watch(
  () => [props.sourceFile, props.plan.mode, props.expectedMd5],
  () => {
    startConfirmed.value = false
    lockCodename.value = ''
    lockConfirmed.value = false
    localError.value = null
    store.reset()
  }
)

onBeforeUnmount(() => store.reset())
</script>

<template>
  <section
    class="rounded-3xl border border-red-200 bg-white p-6 shadow-sm dark:border-red-900 dark:bg-white/5"
  >
    <div class="flex flex-col justify-between gap-4 lg:flex-row lg:items-start">
      <div>
        <p class="text-xs font-semibold tracking-widest text-red-700 uppercase dark:text-red-300">
          實驗性 Fastboot 刷寫
        </p>
        <h2 class="mt-2 text-xl font-medium">驗證、提取、預檢後才可開始</h2>
        <p class="mt-2 max-w-3xl text-sm text-black/60 dark:text-white/60">
          USB 權限只會在你按下「連接 Fastboot
          裝置」後要求。取消會在目前分區操作結束後阻止下一筆操作。
        </p>
        <p
          class="mt-3 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-900 dark:bg-red-950 dark:text-red-100"
        >
          此流程尚未完成實體裝置驗證，僅供受控研究測試；正式建置預設不啟用。
        </p>
      </div>
      <button
        v-if="logs.length > 0"
        class="rounded-xl border border-black/15 px-4 py-2 text-sm dark:border-white/20"
        type="button"
        @click="exportLogs"
      >
        匯出刷機記錄（不含序號）
      </button>
    </div>

    <div class="mt-6 flex flex-wrap gap-3">
      <button
        class="bg-brand-primary rounded-xl px-5 py-2.5 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-50"
        :disabled="state === 'inspecting' || state === 'extracting' || state === 'flashing'"
        type="button"
        @click="verifyPackage"
      >
        1. 串流驗證 TGZ MD5
      </button>
      <button
        class="rounded-xl border border-black/15 px-5 py-2.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40 dark:border-white/20"
        :disabled="state !== 'downloaded'"
        type="button"
        @click="chooseDirectoryAndExtract"
      >
        2. 選擇暫存目錄並提取
      </button>
      <button
        class="rounded-xl border border-black/15 px-5 py-2.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40 dark:border-white/20"
        :disabled="state !== 'awaiting-device'"
        type="button"
        @click="store.connectAndPreflight"
      >
        3. 連接 Fastboot 裝置並預檢
      </button>
      <button
        v-if="canCancel"
        class="rounded-xl px-4 py-2.5 text-sm text-red-700 underline dark:text-red-300"
        type="button"
        @click="store.cancel"
      >
        取消後續操作
      </button>
    </div>

    <div v-if="state === 'inspecting' && md5Progress" class="mt-4 text-sm" aria-live="polite">
      MD5 驗證：{{ md5Progress.percent.toFixed(1) }}%
    </div>
    <div
      v-if="state === 'extracting' && extractionProgress"
      class="mt-4 text-sm"
      aria-live="polite"
    >
      已提取 {{ extractionProgress.filesExtracted }} / {{ extractionProgress.totalFiles }}：
      <span class="font-mono">{{ extractionProgress.currentPath ?? '準備中' }}</span>
    </div>

    <div v-if="preflight" class="mt-6 rounded-2xl border border-black/10 p-4 dark:border-white/10">
      <h3 class="font-medium">執行前預檢</h3>
      <dl class="mt-3 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <div v-for="(value, name) in preflight.identity.variables" :key="name">
          <dt class="font-mono text-xs text-black/50 dark:text-white/50">{{ name }}</dt>
          <dd class="mt-1 break-all">{{ value ?? 'unknown' }}</dd>
        </div>
      </dl>
      <ul
        v-if="preflight.issues.length"
        class="mt-4 space-y-1 text-sm text-red-700 dark:text-red-300"
      >
        <li v-for="issue in preflight.issues" :key="issue.code">• {{ issue.message }}</li>
      </ul>
      <p v-else class="mt-4 text-sm font-medium text-green-700 dark:text-green-300">
        Product、解鎖狀態、MD5、映像與 FlashPlan 均已通過預檢。
      </p>
    </div>

    <div v-if="state === 'plan-ready'" class="mt-6 rounded-2xl bg-red-50 p-5 dark:bg-red-950/40">
      <label class="flex items-start gap-3 text-sm">
        <input v-model="startConfirmed" class="mt-1" type="checkbox" />
        <span>我已確認裝置、ROM 與所選腳本模式，了解刷寫中斷可能導致裝置無法開機。</span>
      </label>
      <button
        class="mt-4 rounded-xl bg-red-700 px-5 py-2.5 text-sm font-medium text-white disabled:opacity-40"
        :disabled="!startConfirmed"
        type="button"
        @click="store.startFlashing"
      >
        開始依 FlashPlan 刷寫
      </button>
    </div>

    <div
      v-if="state === 'flashing' || state === 'waiting-reconnect'"
      class="mt-6 rounded-2xl border border-black/10 p-5 dark:border-white/10"
      aria-live="polite"
    >
      <div class="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <p>總操作：{{ execution.completedOperations }} / {{ execution.totalOperations }}</p>
        <p>目前：{{ operationLabel(execution.currentOperation) }}</p>
        <p>階段：{{ execution.partitionProgress?.phase ?? '等待裝置回應' }}</p>
        <p>已耗時：{{ formatElapsed(execution.elapsedMs) }}</p>
      </div>
      <div
        v-if="execution.partitionProgress"
        class="mt-4 h-2 overflow-hidden rounded-full bg-black/10"
      >
        <div
          class="bg-brand-primary h-full"
          :style="{ width: `${execution.partitionProgress.percent}%` }"
        ></div>
      </div>
      <button
        v-if="state === 'waiting-reconnect'"
        class="mt-4 rounded-xl border border-black/15 px-5 py-2.5 text-sm font-medium dark:border-white/20"
        type="button"
        @click="store.reconnectDevice"
      >
        重新選擇已切換模式的裝置
      </button>
    </div>

    <div
      v-if="state === 'awaiting-lock-confirmation'"
      class="mt-6 rounded-2xl border-2 border-red-600 bg-red-50 p-5 dark:bg-red-950/50"
    >
      <h3 class="font-semibold text-red-800 dark:text-red-200">刷寫已全部成功，尚未重新鎖定</h3>
      <p class="mt-2 text-sm">
        重新鎖定錯誤 ROM 可能使裝置無法啟動。系統會再次讀取 product；請輸入
        <strong>{{ codename }}</strong> 並完成第二次確認。
      </p>
      <input
        v-model="lockCodename"
        class="mt-4 w-full rounded-xl border border-red-300 bg-white px-4 py-2 dark:border-red-800 dark:bg-black/30"
        :placeholder="codename"
      />
      <label class="mt-3 flex items-start gap-3 text-sm">
        <input v-model="lockConfirmed" class="mt-1" type="checkbox" />
        <span>我明確要求重新鎖定 Bootloader，並已確認此 ROM 與目前裝置完全相符。</span>
      </label>
      <button
        class="mt-4 rounded-xl bg-red-700 px-5 py-2.5 text-sm font-medium text-white disabled:opacity-40"
        :disabled="!lockConfirmed || lockCodename.trim().toLowerCase() !== codename"
        type="button"
        @click="store.confirmBootloaderLock(lockCodename, lockConfirmed)"
      >
        再次檢查 product 並重新鎖定
      </button>
    </div>

    <p
      v-if="state === 'completed'"
      class="mt-6 rounded-xl bg-green-50 p-4 text-green-800 dark:bg-green-950 dark:text-green-100"
    >
      FlashPlan 已完成。
    </p>
    <p
      v-if="localError || errorMessage"
      class="mt-4 rounded-xl bg-red-50 p-4 text-sm text-red-900 dark:bg-red-950 dark:text-red-100"
    >
      {{ localError ?? errorMessage }}
    </p>

    <details v-if="logs.length" class="mt-6">
      <summary class="cursor-pointer text-sm font-medium">操作記錄（{{ logs.length }} 筆）</summary>
      <ol class="mt-3 max-h-64 space-y-2 overflow-auto font-mono text-xs">
        <li v-for="(entry, index) in logs" :key="`${entry.timestamp}-${index}`">
          {{ entry.timestamp }} #{{ entry.operationIndex + 1 }} {{ entry.operationType }}
          {{ entry.partition ?? '' }} — {{ entry.status }}
        </li>
      </ol>
    </details>
  </section>
</template>
