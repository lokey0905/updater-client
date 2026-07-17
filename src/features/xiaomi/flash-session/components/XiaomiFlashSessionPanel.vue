<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onBeforeUnmount, ref, watch } from 'vue'

import type { RomArchiveIntegrityEvidence } from '@/core/download/RomIntegrityEvidenceService'
import { featureFlags } from '@/config/features'

import type { XiaomiFlashOperation, XiaomiFlashPlan } from '../../flash-plan/types'
import type { XiaomiExtractionDirectoryHandle } from '../../package/services/XiaomiImageExtractor'
import type { XiaomiPackageInspection } from '../../package/types'
import type { PhysicalValidationExecutionScope } from '../physicalTypes'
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
  physicalState,
  physicalReadiness,
  physicalResolvedPlan,
  physicalLogs,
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
const destructiveConfirmed = ref(false)
const modeTransitionConfirmed = ref(false)
const physicalDirectorySelected = ref(false)
const validationScope = ref<'full-plan' | 'stop-before' | 'single-operation'>('full-plan')
const validationOperationIndex = ref(0)
const localError = ref<string | null>(null)
let wakeLock: { release(): Promise<void> } | null = null

const physicalExecutionEnabled =
  featureFlags.experimentalFlashing && featureFlags.physicalFastbootFlashing
const physicalValidationModeEnabled = import.meta.env.DEV && physicalExecutionEnabled

const canCancel = computed(() =>
  ['inspecting', 'extracting', 'flashing', 'waiting-reconnect'].includes(state.value)
)
const physicalIsBusy = computed(() =>
  [
    'connecting',
    'preflight',
    'resolving-plan',
    'extracting-images',
    'flashing',
    'reconnecting',
    'cancel-requested'
  ].includes(physicalState.value)
)
const overallProgressPercent = computed(() => {
  if (execution.value.totalOperations <= 0) return 0
  const currentFraction = execution.value.partitionProgress?.fraction ?? 0
  return Math.min(
    100,
    ((execution.value.completedOperations + currentFraction) / execution.value.totalOperations) *
      100
  )
})
const highRiskOperations = computed(
  () =>
    activeResolvedPlan.value?.operations.filter(
      (operation): operation is Extract<XiaomiFlashOperation, { type: 'fastboot-command' }> =>
        operation.type === 'fastboot-command' && operation.risk !== 'read-only'
    ) ?? []
)
const physicalOperations = computed(() => physicalResolvedPlan.value?.operations ?? [])
const hasDestructiveOperations = computed(() =>
  physicalOperations.value.some(
    ({ operation }) =>
      ['erase', 'format', 'wipe'].includes(operation.type) ||
      (operation.type === 'flash' &&
        ['userdata', 'metadata'].includes(operation.partition.toLowerCase()))
  )
)
const hasBootloaderStateChanges = computed(() =>
  physicalOperations.value.some(
    ({ operation }) =>
      operation.type === 'lock-bootloader' ||
      (operation.type === 'fastboot-command' &&
        ['bootloader-lock', 'bootloader-unlock'].includes(operation.risk))
  )
)
const hasModeTransitions = computed(() =>
  physicalOperations.value.some(
    ({ operation }) => operation.type === 'fastboot-command' && operation.risk === 'mode-transition'
  )
)
const physicalPlanSummary = computed(() => {
  const operations = physicalOperations.value.map((item) => item.operation)
  return {
    flashCount: operations.filter((operation) => operation.type === 'flash').length,
    eraseCount: operations.filter((operation) => operation.type === 'erase').length,
    formatCount: operations.filter((operation) => operation.type === 'format').length,
    literalCommandCount: operations.filter((operation) => operation.type === 'fastboot-command')
      .length,
    rebootCount: operations.filter((operation) => operation.type === 'reboot').length,
    setActiveCount: operations.filter((operation) => operation.type === 'set-active').length,
    userdataEffect:
      props.plan.effects.wipesUserdata ||
      operations.some(
        (operation) => 'partition' in operation && operation.partition.toLowerCase() === 'userdata'
      ),
    metadataEffect:
      props.plan.effects.wipesMetadata ||
      operations.some(
        (operation) => 'partition' in operation && operation.partition.toLowerCase() === 'metadata'
      ),
    bootChainEffect: props.plan.effects.flashesCriticalPartitions
  }
})

function operationLabel(operation: XiaomiFlashOperation | null): string {
  if (!operation) return '尚未開始'
  if ('partition' in operation) return `${operation.type} ${operation.partition}`
  if (operation.type === 'reboot') return `reboot ${operation.target}`
  if (operation.type === 'fastboot-command') {
    return operation.rawCommand
  }
  return operation.type
}

function operationSourceLabel(operation: XiaomiFlashOperation): string {
  if (operation.type === 'fastboot-command') {
    return `${operation.sourceScript}:${operation.sourceLine}`
  }
  if ('source' in operation && operation.source) {
    return `${operation.source.sourceScript}:${operation.source.sourceLineStart}`
  }
  return `${physicalResolvedPlan.value?.canonicalScript ?? props.plan.sourceScript}:unknown`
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
  const plan = physicalResolvedPlan.value
  if (!plan) return
  let scope: PhysicalValidationExecutionScope = { type: 'full-plan' }
  if (physicalValidationModeEnabled && validationScope.value !== 'full-plan') {
    scope = {
      type: validationScope.value,
      operationIndex: validationOperationIndex.value
    }
  }
  void store.startPhysicalFlashing(
    {
      planHash: plan.planHash,
      primaryConfirmed: startConfirmed.value,
      destructiveConfirmed: destructiveConfirmed.value,
      bootloaderStateChangeConfirmed: false,
      modeTransitionConfirmed: modeTransitionConfirmed.value,
      vendorCommandsConfirmed: vendorCommandConfirmed.value
    },
    scope
  )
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
    store.setPhysicalExtractionDirectory(directory)
    physicalDirectorySelected.value = true
  } catch (error: unknown) {
    if (!(error instanceof DOMException && error.name === 'AbortError')) {
      localError.value = error instanceof Error ? error.message : '無法開啟暫存目錄。'
    }
  }
}

function runPhysicalDryRun(): void {
  void store.runPhysicalDryRun(props.inspection, props.plan)
}

function requestCancel(): void {
  if (physicalExecutorActive()) store.requestPhysicalCancel()
  else store.cancel()
}

function physicalExecutorActive(): boolean {
  return ['flashing', 'reconnecting', 'cancel-requested'].includes(physicalState.value)
}

function reconnect(): void {
  if (physicalState.value === 'reconnecting') void store.reconnectPhysicalDevice()
  else void store.reconnectDevice()
}

function beforeUnload(event: BeforeUnloadEvent): void {
  if (!physicalExecutorActive()) return
  event.preventDefault()
  event.returnValue = ''
}

async function updateWakeLock(active: boolean): Promise<void> {
  if (!active) {
    await wakeLock?.release().catch(() => undefined)
    wakeLock = null
    return
  }
  const manager = (
    navigator as Navigator & {
      wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> }
    }
  ).wakeLock
  if (!manager || wakeLock) return
  wakeLock = await manager.request('screen').catch(() => null)
}

function exportLogs(): void {
  const url = URL.createObjectURL(store.exportLogs(true))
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
    destructiveConfirmed.value = false
    modeTransitionConfirmed.value = false
    validationScope.value = 'full-plan'
    validationOperationIndex.value = 0
    physicalDirectorySelected.value = false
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

watch(
  physicalState,
  (nextState) => {
    const active = ['flashing', 'reconnecting', 'cancel-requested'].includes(nextState)
    if (active) window.addEventListener('beforeunload', beforeUnload)
    else window.removeEventListener('beforeunload', beforeUnload)
    void updateWakeLock(active)
  },
  { immediate: true }
)

onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', beforeUnload)
  void updateWakeLock(false)
  store.reset()
})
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
        v-if="logs.length > 0 || physicalLogs.length > 0"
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
        :disabled="state !== 'downloaded' || physicalIsBusy"
        type="button"
        @click="chooseDirectoryAndExtract"
      >
        2. 選擇映像暫存目錄
      </button>
      <button
        class="rounded-xl border border-black/15 px-5 py-2.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40 dark:border-white/20"
        :disabled="!physicalDirectorySelected || state !== 'downloaded' || physicalIsBusy"
        type="button"
        @click="runPhysicalDryRun"
      >
        3. 執行實體預檢與 Dry-run
      </button>
      <button
        v-if="canCancel || physicalIsBusy"
        class="rounded-xl px-4 py-2.5 text-sm text-red-700 underline dark:text-red-300"
        type="button"
        @click="requestCancel"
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
      v-if="(state === 'extracting' || physicalState === 'extracting-images') && extractionProgress"
      class="mt-4 text-sm"
      aria-live="polite"
    >
      已提取 {{ extractionProgress.filesExtracted }} / {{ extractionProgress.totalFiles }}：
      <span class="font-mono">{{ extractionProgress.currentPath ?? '準備中' }}</span>
    </div>

    <div
      v-if="physicalReadiness"
      class="mt-6 rounded-2xl border border-black/10 p-5 dark:border-white/10"
    >
      <h3 class="font-semibold">Physical Fastboot readiness</h3>
      <div class="mt-3 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <p>Dry-run：{{ physicalReadiness.readyForDryRun ? '通過' : '阻擋' }}</p>
        <p>實體執行：{{ physicalReadiness.readyForExecution ? '可用' : '未開放' }}</p>
        <p>Product：{{ physicalReadiness.device.product ?? 'unknown' }}</p>
        <p>Slot：{{ physicalReadiness.device.currentSlot ?? 'unknown' }}</p>
      </div>
      <p class="mt-3 text-xs break-all text-black/60 dark:text-white/60">
        Physical plan hash：{{ physicalReadiness.plan.resolvedPlanHash ?? '尚未建立' }}
      </p>
      <ul
        v-if="physicalReadiness.plan.blockingIssues.length"
        class="mt-3 space-y-1 text-sm text-red-700 dark:text-red-300"
      >
        <li v-for="issue in physicalReadiness.plan.blockingIssues" :key="issue">• {{ issue }}</li>
      </ul>
      <ul
        v-if="physicalReadiness.plan.executionBlockingIssues.length"
        class="mt-3 space-y-1 text-sm text-amber-800 dark:text-amber-200"
      >
        <li v-for="issue in physicalReadiness.plan.executionBlockingIssues" :key="issue">
          • {{ issue }}
        </li>
      </ul>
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
      v-if="state === 'plan-ready' && physicalResolvedPlan"
      class="mt-6 rounded-2xl bg-red-50 p-5 dark:bg-red-950/40"
    >
      <h3 class="font-semibold">Physical ResolvedFlashPlan 最終確認</h3>
      <p class="mt-2 text-sm">
        Canonical script：<span class="font-mono">{{ physicalResolvedPlan.canonicalScript }}</span>
      </p>
      <p class="mt-1 text-xs break-all text-black/60 dark:text-white/60">
        Plan hash：<span class="font-mono">{{ physicalResolvedPlan.planHash }}</span>
      </p>
      <p class="mt-1 text-sm">
        總映像大小：{{ formatBytes(physicalResolvedPlan.totalImageBytes) }}
      </p>
      <dl
        class="mt-4 grid gap-3 rounded-xl bg-white/70 p-4 text-sm sm:grid-cols-2 lg:grid-cols-4 dark:bg-black/20"
      >
        <div>
          <dt class="text-xs opacity-60">ROM</dt>
          <dd>{{ sourceFile.name }}</dd>
        </div>
        <div>
          <dt class="text-xs opacity-60">Device product</dt>
          <dd>{{ physicalReadiness?.device.product ?? 'unknown' }}</dd>
        </div>
        <div>
          <dt class="text-xs opacity-60">模式</dt>
          <dd>{{ plan.mode }}</dd>
        </div>
        <div>
          <dt class="text-xs opacity-60">Flash</dt>
          <dd>{{ physicalPlanSummary.flashCount }}</dd>
        </div>
        <div>
          <dt class="text-xs opacity-60">Erase / Format</dt>
          <dd>{{ physicalPlanSummary.eraseCount }} / {{ physicalPlanSummary.formatCount }}</dd>
        </div>
        <div>
          <dt class="text-xs opacity-60">OEM / literal</dt>
          <dd>{{ physicalPlanSummary.literalCommandCount }}</dd>
        </div>
        <div>
          <dt class="text-xs opacity-60">Reboot / set_active</dt>
          <dd>{{ physicalPlanSummary.rebootCount }} / {{ physicalPlanSummary.setActiveCount }}</dd>
        </div>
        <div>
          <dt class="text-xs opacity-60">Userdata</dt>
          <dd>{{ physicalPlanSummary.userdataEffect ? '會變更' : '未辨識到變更' }}</dd>
        </div>
        <div>
          <dt class="text-xs opacity-60">Metadata</dt>
          <dd>{{ physicalPlanSummary.metadataEffect ? '會變更' : '未辨識到變更' }}</dd>
        </div>
        <div>
          <dt class="text-xs opacity-60">Boot chain</dt>
          <dd>{{ physicalPlanSummary.bootChainEffect ? '涉及' : '未辨識到' }}</dd>
        </div>
        <div>
          <dt class="text-xs opacity-60">Bootloader 狀態</dt>
          <dd>{{ hasBootloaderStateChanges ? '會變更（二次確認）' : '不變更' }}</dd>
        </div>
        <div>
          <dt class="text-xs opacity-60">特殊模式切換</dt>
          <dd>{{ hasModeTransitions ? '涉及' : '未辨識到' }}</dd>
        </div>
      </dl>
      <ol
        class="mt-4 max-h-64 space-y-1 overflow-auto rounded-xl bg-white/70 p-3 font-mono text-xs dark:bg-black/20"
      >
        <li
          v-for="item in physicalResolvedPlan.operations"
          :key="`${item.index}-${item.operation.type}`"
        >
          #{{ item.index + 1 }} {{ operationLabel(item.operation) }}
          <span v-if="item.partition">
            — {{ item.partition.scriptPartition }} → {{ item.partition.transportPartition }}
          </span>
          <span v-if="item.operation.type === 'flash'">
            ← {{ item.operation.archivePath }} ({{ formatBytes(item.imageSize) }})
          </span>
          <span v-if="item.operation.type === 'fastboot-command'">
            — {{ item.operation.rawCommand }} [{{ item.operation.risk }}]
          </span>
          <span class="block opacity-60">source {{ operationSourceLabel(item.operation) }}</span>
        </li>
      </ol>
      <label
        v-if="highRiskOperations.length"
        class="mt-4 flex items-start gap-3 rounded-xl border border-amber-400 bg-amber-50 p-4 text-sm dark:border-amber-700 dark:bg-amber-950/50"
      >
        <input v-model="vendorCommandConfirmed" class="mt-1" type="checkbox" />
        <span>
          我確認依選定 ROM 的 canonical flash_all.bat 原始順序執行下列高風險 literal Fastboot
          指令。這些指令會顯示在 ResolvedFlashPlan，且任何 FAIL、timeout 或斷線都會立即停止。
          <strong
            v-for="operation in highRiskOperations"
            :key="`${operation.sourceLine}-${operation.rawCommand}`"
            class="mt-1 block font-mono"
          >
            fastboot {{ operation.rawCommand }}
          </strong>
        </span>
      </label>
      <label
        v-if="hasDestructiveOperations"
        class="mt-3 flex items-start gap-3 text-sm text-red-800 dark:text-red-200"
      >
        <input v-model="destructiveConfirmed" class="mt-1" type="checkbox" />
        <span>我確認計畫包含 erase、format、-w 或 userdata／metadata 覆寫。</span>
      </label>
      <label
        v-if="hasBootloaderStateChanges"
        class="mt-3 flex items-start gap-3 text-sm text-red-800 dark:text-red-200"
      >
        <span>
          Bootloader lock／unlock 不會在主要刷寫階段執行；所有先前 operation 成功後，系統會重新讀取
          product，並要求 codename 與獨立二次確認。
        </span>
      </label>
      <label
        v-if="hasModeTransitions"
        class="mt-3 flex items-start gap-3 text-sm text-red-800 dark:text-red-200"
      >
        <input v-model="modeTransitionConfirmed" class="mt-1" type="checkbox" />
        <span>我確認計畫包含 EDL 或其他特殊模式切換。</span>
      </label>
      <div
        v-if="physicalValidationModeEnabled"
        class="mt-4 rounded-xl border border-violet-300 bg-violet-50 p-4 text-sm dark:border-violet-800 dark:bg-violet-950/40"
      >
        <p class="font-semibold">Developer Physical validation mode</p>
        <p class="mt-1 text-xs">
          此模式只允許選取 immutable ResolvedFlashPlan 內既有 operation，不代表完整刷機已驗證。
        </p>
        <label class="mt-3 block">
          執行範圍
          <select
            v-model="validationScope"
            class="mt-1 block w-full rounded-lg border border-black/15 bg-white px-3 py-2 dark:border-white/20 dark:bg-black/30"
          >
            <option value="full-plan">完整計畫</option>
            <option value="stop-before">執行到指定 operation 前停止</option>
            <option value="single-operation">只執行指定 operation</option>
          </select>
        </label>
        <label v-if="validationScope !== 'full-plan'" class="mt-3 block">
          固定 operation
          <select
            v-model.number="validationOperationIndex"
            class="mt-1 block w-full rounded-lg border border-black/15 bg-white px-3 py-2 font-mono text-xs dark:border-white/20 dark:bg-black/30"
          >
            <option
              v-for="item in physicalResolvedPlan.operations"
              :key="item.index"
              :value="item.index"
            >
              #{{ item.index + 1 }} {{ operationLabel(item.operation) }}
            </option>
          </select>
        </label>
      </div>
      <label class="flex items-start gap-3 text-sm">
        <input v-model="startConfirmed" class="mt-1" type="checkbox" />
        <span>我已確認裝置、ROM 與所選腳本模式，了解刷寫中斷可能導致裝置無法開機。</span>
      </label>
      <button
        v-if="physicalExecutionEnabled"
        class="mt-4 rounded-xl bg-red-700 px-5 py-2.5 text-sm font-medium text-white disabled:opacity-40"
        :disabled="
          !startConfirmed ||
          !physicalReadiness?.readyForExecution ||
          (highRiskOperations.length > 0 && !vendorCommandConfirmed) ||
          (hasDestructiveOperations && !destructiveConfirmed) ||
          (hasModeTransitions && !modeTransitionConfirmed)
        "
        type="button"
        @click="startFlashing"
      >
        開始依已確認的 Physical FlashPlan 刷寫
      </button>
      <p v-else class="mt-4 text-sm font-medium text-amber-800 dark:text-amber-200">
        Production physical execution capability 未啟用；本頁只提供實體預檢與 dry-run。
      </p>
    </div>

    <div
      v-if="
        state === 'flashing' ||
        state === 'waiting-reconnect' ||
        physicalState === 'cancel-requested'
      "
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
      <p class="mt-2 text-xs text-black/55 dark:text-white/55">
        整體進度：{{ overallProgressPercent.toFixed(1) }}%（依已完成 operation 與目前 image bytes）
      </p>
      <button
        v-if="state === 'waiting-reconnect'"
        class="mt-4 rounded-xl border border-black/15 px-5 py-2.5 text-sm font-medium dark:border-white/20"
        type="button"
        @click="reconnect"
      >
        重新選擇已切換模式的裝置
      </button>
      <p
        v-if="physicalState === 'cancel-requested'"
        class="mt-4 rounded-xl bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100"
      >
        正在完成目前的 Fastboot 操作，完成後停止。請勿拔除 USB。
      </p>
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
    <details v-if="physicalLogs.length" class="mt-6">
      <summary class="cursor-pointer text-sm font-medium">
        Physical operation 記錄（{{ physicalLogs.length }} 筆）
      </summary>
      <ol class="mt-3 max-h-64 space-y-2 overflow-auto font-mono text-xs">
        <li v-for="(entry, index) in physicalLogs" :key="`${entry.startedAt}-${index}`">
          {{ entry.startedAt }} #{{ entry.index + 1 }} {{ entry.type }}
          {{ entry.partition ?? '' }} — {{ entry.status }}
        </li>
      </ol>
    </details>
  </section>
</template>
