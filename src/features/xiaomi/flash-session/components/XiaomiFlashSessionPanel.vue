<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onBeforeUnmount, ref, watch } from 'vue'

import type { RomArchiveIntegrityEvidence } from '@/core/download/RomIntegrityEvidenceService'

import type { XiaomiFlashOperation, XiaomiFlashPlan } from '../../flash-plan/types'
import type { XiaomiExtractionDirectoryHandle } from '../../package/services/XiaomiImageExtractor'
import type { XiaomiPackageInspection } from '../../package/types'
import { useXiaomiFlashSessionStore } from '../stores/xiaomiFlashSession'

interface WindowWithDirectoryPicker extends Window {
  showDirectoryPicker?: () => Promise<XiaomiExtractionDirectoryHandle>
}

const props = defineProps<{
  codename: string
  expectedMd5: string | null
  expectedSizeText: string | null
  checksumReferenceSource: string | null
  sourceSafetyPassed: boolean
  inspection: XiaomiPackageInspection
  plan: XiaomiFlashPlan
  sourceFile: File
  integrityEvidence: RomArchiveIntegrityEvidence
}>()
const emit = defineEmits<{ evidenceInvalidated: [] }>()

const store = useXiaomiFlashSessionStore()
const {
  state,
  integrity,
  md5Progress,
  extractionProgress,
  preflight,
  activeResolvedPlan,
  execution,
  logs,
  errorMessage
} = storeToRefs(store)
const startConfirmed = ref(false)
const unverifiedCodename = ref('')
const understandsNoTrustedChecksum = ref(false)
const understandsLocalHashesAreNotOfficial = ref(false)
const acceptsDeviceRiskAndNoRelock = ref(false)
const lockCodename = ref('')
const lockConfirmed = ref(false)
const vendorCommandConfirmed = ref(false)
const localError = ref<string | null>(null)

const canCancel = computed(() =>
  ['inspecting', 'extracting', 'flashing', 'waiting-reconnect'].includes(state.value)
)
const oemOperations = computed(
  () =>
    activeResolvedPlan.value?.operations.filter(
      (operation): operation is Extract<XiaomiFlashOperation, { type: 'oem' }> =>
        operation.type === 'oem'
    ) ?? []
)

function operationLabel(operation: XiaomiFlashOperation | null): string {
  if (!operation) return '尚未開始'
  if ('partition' in operation) return `${operation.type} ${operation.partition}`
  if (operation.type === 'reboot') return `reboot ${operation.target}`
  if (operation.type === 'oem' || operation.type === 'flashing') return operation.rawCommand
  return operation.type
}

function formatElapsed(milliseconds: number): string {
  const seconds = Math.floor(milliseconds / 1000)
  const minutes = Math.floor(seconds / 60)
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`
}

function formatBytes(bytes: number | null): string {
  if (bytes === null) return 'unknown'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value.toFixed(unit === 0 ? 0 : 2)} ${units[unit]}`
}

function verifyPackage(): void {
  localError.value = null
  void store.verifyPackage(
    props.sourceFile,
    props.expectedMd5,
    props.expectedSizeText,
    props.codename,
    props.checksumReferenceSource,
    props.sourceSafetyPassed
  )
}

function authorizeUnverifiedRom(): void {
  store.authorizeUnverifiedRom(unverifiedCodename.value, {
    understandsNoTrustedChecksum: understandsNoTrustedChecksum.value,
    understandsLocalHashesAreNotOfficial: understandsLocalHashesAreNotOfficial.value,
    acceptsDeviceRiskAndNoRelock: acceptsDeviceRiskAndNoRelock.value
  })
}

function startFlashing(): void {
  const resolved = activeResolvedPlan.value
  if (!resolved) return
  store.confirmResolvedPlan(resolved.resolutionHash, vendorCommandConfirmed.value)
  void store.startFlashing()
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
  () => [
    props.sourceFile,
    props.plan.mode,
    props.expectedMd5,
    props.expectedSizeText,
    props.integrityEvidence.fileToken,
    props.integrityEvidence.archiveInspectionHash
  ],
  async () => {
    startConfirmed.value = false
    unverifiedCodename.value = ''
    understandsNoTrustedChecksum.value = false
    understandsLocalHashesAreNotOfficial.value = false
    acceptsDeviceRiskAndNoRelock.value = false
    lockCodename.value = ''
    lockConfirmed.value = false
    vendorCommandConfirmed.value = false
    localError.value = null
    store.reset()
    const accepted = await store.useIntegrityEvidence(
      props.sourceFile,
      props.integrityEvidence,
      props.codename,
      props.sourceSafetyPassed,
      { scriptHashes: props.integrityEvidence.scriptHashes }
    )
    if (!accepted) emit('evidenceInvalidated')
  },
  { immediate: true }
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
        {{
          integrity.status === 'not-calculated'
            ? expectedMd5
              ? '1. 背景驗證 MD5'
              : '1. 背景計算 MD5 與 SHA-256'
            : '重新完整驗證 TGZ'
        }}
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
      背景雜湊計算：{{ md5Progress.percent.toFixed(1) }}%
    </div>
    <div
      v-if="integrity.status !== 'not-calculated'"
      class="mt-4 grid gap-2 rounded-2xl border border-black/10 p-4 text-sm dark:border-white/10"
    >
      <p>
        完整性狀態：<strong>{{ integrity.status }}</strong>
      </p>
      <p class="break-all">
        本機 MD5：<span class="font-mono">{{ integrity.calculatedMd5 }}</span>
      </p>
      <p v-if="integrity.calculatedSha256" class="break-all">
        本機 SHA-256：<span class="font-mono">{{ integrity.calculatedSha256 }}</span>
      </p>
      <p v-else-if="integrity.status === 'trusted-match'">
        上游提供可信 MD5；本流程不另行計算 SHA-256。
      </p>
      <p>
        檔案大小：{{ formatBytes(integrity.fileSizeBytes) }}（上游顯示：{{
          expectedSizeText ?? '無'
        }}）
      </p>
      <p
        v-if="integrity.status === 'reference-unavailable'"
        class="font-medium text-amber-800 dark:text-amber-200"
      >
        可信校驗值未提供。本機 SHA-256 只用於識別此次檔案，不代表官方驗證成功。
      </p>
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
      <p
        v-else-if="preflight.policy.overrideRequired && !preflight.policy.allowed"
        class="mt-4 text-sm font-medium text-amber-700 dark:text-amber-300"
      >
        所有不可覆寫的預檢已通過；仍須完成未驗證 ROM 人工授權。
      </p>
      <p v-else class="mt-4 text-sm font-medium text-green-700 dark:text-green-300">
        Product、解鎖狀態、MD5、映像與 FlashPlan 均已通過預檢。
      </p>
    </div>

    <div
      v-if="state === 'awaiting-unverified-rom-authorization'"
      class="mt-6 rounded-2xl border-2 border-amber-600 bg-amber-50 p-5 dark:bg-amber-950/50"
    >
      <h3 class="text-lg font-semibold text-amber-900 dark:text-amber-100">可信校驗值未提供</h3>
      <p class="mt-2 text-sm leading-6">
        此 TGZ 沒有可供比對的可信 checksum。即使本機
        MD5、SHA-256、TGZ、腳本、映像、product、解鎖狀態與 anti-rollback
        預檢均已完成，仍無法證明檔案由官方完整發布。
      </p>
      <dl class="mt-4 grid gap-3 text-sm sm:grid-cols-2">
        <div>
          <dt class="text-black/55 dark:text-white/55">Filename</dt>
          <dd class="mt-1 font-mono break-all">{{ sourceFile.name }}</dd>
        </div>
        <div>
          <dt class="text-black/55 dark:text-white/55">Size</dt>
          <dd class="mt-1">{{ formatBytes(integrity.fileSizeBytes) }}</dd>
        </div>
        <div>
          <dt class="text-black/55 dark:text-white/55">本機 MD5</dt>
          <dd class="mt-1 font-mono break-all">{{ integrity.calculatedMd5 }}</dd>
        </div>
        <div>
          <dt class="text-black/55 dark:text-white/55">本機 SHA-256</dt>
          <dd class="mt-1 font-mono break-all">{{ integrity.calculatedSha256 }}</dd>
        </div>
      </dl>

      <div class="mt-5 space-y-3">
        <label class="flex items-start gap-3 text-sm">
          <input v-model="understandsNoTrustedChecksum" class="mt-1" type="checkbox" />
          <span>我了解此 ROM 沒有可信 checksum，無法確認與官方檔案完全相同。</span>
        </label>
        <label class="flex items-start gap-3 text-sm">
          <input v-model="understandsLocalHashesAreNotOfficial" class="mt-1" type="checkbox" />
          <span>我了解本機 MD5 與 SHA-256 只是計算結果，不代表官方驗證成功。</span>
        </label>
        <label class="flex items-start gap-3 text-sm">
          <input v-model="acceptsDeviceRiskAndNoRelock" class="mt-1" type="checkbox" />
          <span>我接受未驗證 ROM 的裝置風險，且了解此流程永遠不允許重新鎖定 Bootloader。</span>
        </label>
      </div>

      <label class="mt-5 block text-sm font-medium" for="unverified-rom-codename">
        輸入目前 codename：{{ codename }}
      </label>
      <input
        id="unverified-rom-codename"
        v-model="unverifiedCodename"
        :autocomplete="'off'"
        class="mt-2 w-full rounded-xl border border-amber-400 bg-white px-4 py-2 font-mono dark:border-amber-700 dark:bg-black/30"
        :placeholder="codename ?? ''"
      />
      <button
        class="mt-4 rounded-xl bg-amber-800 px-5 py-2.5 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-40"
        :disabled="
          !understandsNoTrustedChecksum ||
          !understandsLocalHashesAreNotOfficial ||
          !acceptsDeviceRiskAndNoRelock ||
          unverifiedCodename.trim().toLowerCase() !== codename
        "
        type="button"
        @click="authorizeUnverifiedRom"
      >
        以未驗證 ROM 繼續
      </button>
    </div>

    <div
      v-if="state === 'plan-ready' && activeResolvedPlan"
      class="mt-6 rounded-2xl bg-red-50 p-5 dark:bg-red-950/40"
    >
      <h3 class="font-semibold">ResolvedFlashPlan 最終確認</h3>
      <p class="mt-2 text-sm">
        Canonical script：<span class="font-mono">{{ activeResolvedPlan.canonicalScript }}</span>
      </p>
      <p class="mt-1 text-xs break-all text-black/60 dark:text-white/60">
        Plan hash：<span class="font-mono">{{ activeResolvedPlan.resolutionHash }}</span>
      </p>
      <ol
        class="mt-4 max-h-64 space-y-1 overflow-auto rounded-xl bg-white/70 p-3 font-mono text-xs dark:bg-black/20"
      >
        <li
          v-for="(operation, index) in activeResolvedPlan.operations"
          :key="`${index}-${operation.type}`"
        >
          #{{ index + 1 }} {{ operationLabel(operation) }}
          <span v-if="operation.type === 'flash'"> ← {{ operation.archivePath }}</span>
          <span v-if="operation.type === 'oem'"> — {{ operation.rawCommand }}</span>
        </li>
      </ol>
      <label
        v-if="activeResolvedPlan.operations.some((operation) => operation.type === 'oem')"
        class="mt-4 flex items-start gap-3 rounded-xl border border-amber-400 bg-amber-50 p-4 text-sm dark:border-amber-700 dark:bg-amber-950/50"
      >
        <input v-model="vendorCommandConfirmed" class="mt-1" type="checkbox" />
        <span>
          我確認依選定 ROM 的 canonical flash_all.bat 原始順序執行下列 OEM 指令。這些指令會顯示在
          ResolvedFlashPlan，且任何 FAIL、timeout 或斷線都會立即停止。
          <strong
            v-for="operation in oemOperations"
            :key="`${operation.sourceLine}-${operation.rawCommand}`"
            class="mt-1 block font-mono"
          >
            fastboot {{ operation.rawCommand }}
          </strong>
        </span>
      </label>
      <label class="flex items-start gap-3 text-sm">
        <input v-model="startConfirmed" class="mt-1" type="checkbox" />
        <span>我已確認裝置、ROM 與所選腳本模式，了解刷寫中斷可能導致裝置無法開機。</span>
      </label>
      <button
        class="mt-4 rounded-xl bg-red-700 px-5 py-2.5 text-sm font-medium text-white disabled:opacity-40"
        :disabled="
          !startConfirmed ||
          (activeResolvedPlan.operations.some((operation) => operation.type === 'oem') &&
            !vendorCommandConfirmed)
        "
        type="button"
        @click="startFlashing"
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
