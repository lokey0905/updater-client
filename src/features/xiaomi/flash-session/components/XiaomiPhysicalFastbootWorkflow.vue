<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onBeforeUnmount, ref, watch } from 'vue'

import { featureFlags } from '@/config/features'
import type { RomArchiveIntegrityEvidence } from '@/core/download/RomIntegrityEvidenceService'

import type { XiaomiFlashOperation, XiaomiFlashPlan } from '../../flash-plan/types'
import type { XiaomiExtractionDirectoryHandle } from '../../package/services/XiaomiImageExtractor'
import type { XiaomiPackageInspection } from '../../package/types'
import type {
  PhysicalFastbootConfirmationInput,
  PhysicalValidationExecutionScope
} from '../physicalTypes'
import type { PhysicalFastbootUiPolicyContext } from '../services/PhysicalFastbootUiOrchestrator'
import {
  browserPhysicalFastbootCapabilities,
  useXiaomiPhysicalFastbootUiStore
} from '../stores/xiaomiPhysicalFastbootUi'

interface WindowWithDirectoryPicker extends Window {
  showDirectoryPicker?: () => Promise<XiaomiExtractionDirectoryHandle>
}

interface WakeLockSentinelLike {
  release(): Promise<void>
  released?: boolean
}

const props = defineProps<{
  codename: string
  version: string
  expectedMd5: string | null
  sourceSafetyPassed: boolean
  inspection: XiaomiPackageInspection
  plan: XiaomiFlashPlan
  sourceFile: File
  integrityEvidence: RomArchiveIntegrityEvidence
}>()
const emit = defineEmits<{ evidenceInvalidated: [] }>()

const store = useXiaomiPhysicalFastbootUiStore()
const {
  physicalState,
  dryRunState,
  connection,
  readiness,
  resolvedPlan,
  preflight,
  execution,
  logs,
  reconnectTarget,
  errorCategory,
  errorMessage,
  extractionDirectorySelected
} = storeToRefs(store)

const generalConfirmed = ref(false)
const destructiveConfirmed = ref(false)
const bootloaderStateConfirmed = ref(false)
const modeTransitionConfirmed = ref(false)
const vendorCommandsConfirmed = ref(false)
const unverifiedAcknowledged = ref(false)
const localHashesAcknowledged = ref(false)
const deviceRiskAcknowledged = ref(false)
const unverifiedCodename = ref('')
const operationFilter = ref('all')
const operationLimit = ref(20)
const validationScope = ref<'full-plan' | 'stop-before' | 'single-operation'>('full-plan')
const validationOperationIndex = ref(0)
const localError = ref<string | null>(null)
const wakeLockWarning = ref<string | null>(null)
let wakeLock: WakeLockSentinelLike | null = null

const physicalExecutionEnabled =
  featureFlags.experimentalFlashing && featureFlags.physicalFastbootFlashing
const validationModeEnabled = import.meta.env.DEV && physicalExecutionEnabled
const busy = computed(() =>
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
const dryRunBusy = computed(() =>
  [
    'validating-file',
    'reading-device',
    'resolving-conditionals',
    'extracting-images',
    'resolving-partitions',
    'freezing-plan'
  ].includes(dryRunState.value)
)
const canRunDryRun = computed(
  () =>
    connection.value.connected &&
    extractionDirectorySelected.value &&
    !busy.value &&
    props.integrityEvidence.status !== 'trusted-mismatch' &&
    props.integrityEvidence.status !== 'not-calculated' &&
    props.plan.canonicalScript !== null &&
    props.plan.missingFiles.length === 0
)
const operations = computed(() => resolvedPlan.value?.operations ?? [])
const vendorCommands = computed(() =>
  operations.value.filter(
    ({ operation }) => operation.type === 'fastboot-command' && operation.namespace === 'oem'
  )
)
const hasDestructiveOperations = computed(() =>
  operations.value.some(
    ({ operation }) =>
      ['erase', 'format', 'wipe'].includes(operation.type) ||
      (operation.type === 'flash' &&
        ['userdata', 'metadata'].includes(operation.partition.toLowerCase()))
  )
)
const hasBootloaderStateChanges = computed(() =>
  operations.value.some(
    ({ operation }) =>
      operation.type === 'lock-bootloader' ||
      (operation.type === 'fastboot-command' &&
        ['bootloader-lock', 'bootloader-unlock'].includes(operation.risk))
  )
)
const hasModeTransitions = computed(() =>
  operations.value.some(
    ({ operation }) => operation.type === 'fastboot-command' && operation.risk === 'mode-transition'
  )
)
const unverifiedOverrideAccepted = computed(
  () =>
    props.integrityEvidence.status !== 'reference-unavailable' ||
    (featureFlags.allowUnverifiedRomOverride &&
      unverifiedAcknowledged.value &&
      localHashesAcknowledged.value &&
      deviceRiskAcknowledged.value &&
      unverifiedCodename.value.trim().toLowerCase() === props.codename.trim().toLowerCase())
)
const allConfirmationsComplete = computed(
  () =>
    generalConfirmed.value &&
    (!hasDestructiveOperations.value || destructiveConfirmed.value) &&
    (!hasBootloaderStateChanges.value || bootloaderStateConfirmed.value) &&
    (!hasModeTransitions.value || modeTransitionConfirmed.value) &&
    (vendorCommands.value.length === 0 || vendorCommandsConfirmed.value) &&
    unverifiedOverrideAccepted.value
)
const readinessAllowsExecution = computed(() => {
  const report = readiness.value
  if (!report) return false
  if (report.readyForExecution) return true
  return (
    report.readyForDryRun &&
    unverifiedOverrideAccepted.value &&
    report.plan.executionBlockingIssues.length > 0 &&
    report.plan.executionBlockingIssues.every((issue) => issue.includes('未驗證 ROM'))
  )
})
const canExecute = computed(
  () =>
    physicalExecutionEnabled &&
    readinessAllowsExecution.value &&
    physicalState.value === 'ready-for-confirmation' &&
    allConfirmationsComplete.value
)
const planSummary = computed(() => {
  const planOperations = operations.value.map(({ operation }) => operation)
  return {
    flash: planOperations.filter((operation) => operation.type === 'flash').length,
    erase: planOperations.filter((operation) => operation.type === 'erase').length,
    formatOrWipe: planOperations.filter((operation) => ['format', 'wipe'].includes(operation.type))
      .length,
    setActive: planOperations.filter((operation) => operation.type === 'set-active').length,
    vendor: planOperations.filter((operation) => operation.type === 'fastboot-command').length,
    reboot: planOperations.filter((operation) => operation.type === 'reboot').length
  }
})
const operationTypes = computed(() => [
  'all',
  ...new Set(operations.value.map(({ operation }) => operation.type))
])
const filteredOperations = computed(() =>
  operations.value.filter(
    ({ operation, partition }) =>
      operationFilter.value === 'all' ||
      operation.type === operationFilter.value ||
      partition?.transportPartition.includes(operationFilter.value)
  )
)
const visibleOperations = computed(() => filteredOperations.value.slice(0, operationLimit.value))
const overallProgress = computed(() => {
  if (execution.value.totalOperations === 0) return 0
  const current = execution.value.partitionProgress?.fraction ?? 0
  return Math.min(
    99.9,
    ((execution.value.completedOperations + current) / execution.value.totalOperations) * 100
  )
})
const dryRunLabel = computed(() => {
  const labels: Record<typeof dryRunState.value, string> = {
    idle: '等待開始',
    'validating-file': '重新驗證 File identity 與 integrity evidence',
    'reading-device': '讀取裝置 product／unlocked／anti／CRC／slot／mode',
    'resolving-conditionals': '解析裝置條件與 CRC branch',
    'extracting-images': '串流提取此計畫引用的映像',
    'resolving-partitions': '解析實際 Fastboot 分區',
    'freezing-plan': '凍結計畫並計算 plan hash',
    ready: 'Dry-run 完成',
    blocked: 'Dry-run 有阻擋項目',
    failed: 'Dry-run 失敗'
  }
  return labels[dryRunState.value]
})

function policy(): PhysicalFastbootUiPolicyContext {
  return {
    sourceSafetyPassed: props.sourceSafetyPassed,
    allowUnverifiedRomOverride: featureFlags.allowUnverifiedRomOverride,
    unverifiedRomOverrideAccepted: unverifiedOverrideAccepted.value
  }
}

function draft() {
  if (!props.plan.canonicalScript) throw new Error('所選模式沒有 canonical BAT。')
  return {
    rom: {
      codename: props.codename,
      version: props.version,
      filename: props.sourceFile.name,
      expectedMd5: props.expectedMd5
    },
    archive: {
      file: props.sourceFile,
      fileToken: props.integrityEvidence.fileToken,
      integrityEvidence: props.integrityEvidence,
      inspection: props.inspection
    },
    plan: {
      mode: props.plan.mode,
      parsedPlan: props.plan,
      canonicalScript: props.plan.canonicalScript
    },
    capabilities: browserPhysicalFastbootCapabilities
  }
}

async function chooseExtractionDirectory(): Promise<void> {
  localError.value = null
  const picker = (window as WindowWithDirectoryPicker).showDirectoryPicker
  if (!picker) {
    localError.value = '此瀏覽器不支援 File System Access API，無法提取大型 ROM 映像。'
    return
  }
  try {
    store.setExtractionDirectory(await picker.call(window))
  } catch (error: unknown) {
    if (!(error instanceof DOMException && error.name === 'AbortError')) {
      localError.value = error instanceof Error ? error.message : '無法選擇 ROM 工作目錄。'
    }
  }
}

function connectDevice(): void {
  void store.connectDevice()
}

function disconnectDevice(): void {
  void store.disconnect()
}

function runDryRun(): void {
  localError.value = null
  try {
    void store.runDryRun(draft(), policy())
  } catch (error: unknown) {
    localError.value = error instanceof Error ? error.message : '無法建立 physical session input。'
  }
}

function startExecution(): void {
  const acknowledgements: PhysicalFastbootConfirmationInput = {
    generalConfirmed: generalConfirmed.value,
    destructiveConfirmed: destructiveConfirmed.value,
    bootloaderStateConfirmed: bootloaderStateConfirmed.value,
    modeTransitionConfirmed: modeTransitionConfirmed.value,
    vendorCommandsConfirmed: vendorCommandsConfirmed.value
  }
  if (!store.prepareConfirmation(acknowledgements)) return
  let scope: PhysicalValidationExecutionScope = { type: 'full-plan' }
  if (validationModeEnabled && validationScope.value !== 'full-plan') {
    scope = { type: validationScope.value, operationIndex: validationOperationIndex.value }
  }
  void store.execute(policy(), scope)
}

function reconnectDevice(): void {
  void store.reconnectDevice()
}

function operationLabel(operation: XiaomiFlashOperation | null): string {
  if (!operation) return '尚未開始'
  if ('partition' in operation) return `${operation.type} ${operation.partition}`
  if (operation.type === 'reboot') return `reboot ${operation.target}`
  if (operation.type === 'fastboot-command') return operation.rawCommand
  return operation.type
}

function operationSource(operation: XiaomiFlashOperation): string {
  if (operation.type === 'fastboot-command') {
    return `${operation.sourceScript}:${operation.sourceLine}`
  }
  if ('source' in operation && operation.source) {
    return `${operation.source.sourceScript}:${operation.source.sourceLineStart}`
  }
  return `${resolvedPlan.value?.canonicalScript ?? props.plan.sourceScript}:unknown`
}

function formatBytes(bytes: number | null): string {
  if (bytes === null) return '—'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value.toFixed(unit === 0 ? 0 : 2)} ${units[unit]}`
}

function formatElapsed(milliseconds: number): string {
  const seconds = Math.floor(milliseconds / 1000)
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

function exportLogs(): void {
  const blob = store.exportLogs({
    codename: props.codename,
    version: props.version,
    filename: props.sourceFile.name
  })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `xiaomi-fastboot-${props.codename}-${new Date().toISOString()}.json`
  anchor.click()
  URL.revokeObjectURL(url)
}

function resetConfirmations(): void {
  generalConfirmed.value = false
  destructiveConfirmed.value = false
  bootloaderStateConfirmed.value = false
  modeTransitionConfirmed.value = false
  vendorCommandsConfirmed.value = false
}

function beforeUnload(event: BeforeUnloadEvent): void {
  if (!['flashing', 'reconnecting', 'cancel-requested'].includes(physicalState.value)) return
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
      wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinelLike> }
    }
  ).wakeLock
  if (!manager || (wakeLock && !wakeLock.released)) return
  try {
    wakeLock = await manager.request('screen')
    wakeLockWarning.value = null
  } catch {
    wakeLockWarning.value = '瀏覽器無法維持螢幕喚醒；請避免裝置在刷寫時休眠。'
  }
}

function onVisibilityChange(): void {
  if (
    document.visibilityState === 'visible' &&
    ['flashing', 'reconnecting', 'cancel-requested'].includes(physicalState.value)
  ) {
    void updateWakeLock(true)
  }
}

watch(
  () => [
    props.sourceFile,
    props.integrityEvidence.fileToken,
    props.integrityEvidence.archiveInspectionHash,
    props.plan.mode,
    props.plan.canonicalScript
  ],
  () => {
    resetConfirmations()
    unverifiedAcknowledged.value = false
    localHashesAcknowledged.value = false
    deviceRiskAcknowledged.value = false
    unverifiedCodename.value = ''
    operationLimit.value = 20
    store.invalidate()
  },
  { immediate: true }
)

watch(physicalState, (state) => {
  const active = ['flashing', 'reconnecting', 'cancel-requested'].includes(state)
  if (active) {
    window.addEventListener('beforeunload', beforeUnload)
    document.addEventListener('visibilitychange', onVisibilityChange)
  } else {
    window.removeEventListener('beforeunload', beforeUnload)
    document.removeEventListener('visibilitychange', onVisibilityChange)
  }
  void updateWakeLock(active)
})

watch(resolvedPlan, () => resetConfirmations())

onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', beforeUnload)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  void updateWakeLock(false)
  void store.reset({ disconnect: true })
})
</script>

<template>
  <section
    class="space-y-5 rounded-3xl border border-red-200 bg-white p-5 shadow-sm sm:p-6 dark:border-red-900 dark:bg-white/5"
  >
    <header class="flex flex-col justify-between gap-4 lg:flex-row lg:items-start">
      <div>
        <p class="text-xs font-semibold tracking-widest text-red-700 uppercase dark:text-red-300">
          Experimental physical Fastboot
        </p>
        <h2 class="mt-2 text-xl font-semibold">實體 Fastboot 瀏覽器工作流程</h2>
        <p class="mt-2 max-w-3xl text-sm text-black/60 dark:text-white/60">
          必須先完成唯讀裝置預檢與 dry-run。Vue 元件只呼叫 orchestration service；所有寫入只可能由受
          capability 限制的 executor 送往 fastboot.js／WebUSB。
        </p>
      </div>
      <button
        v-if="logs.length"
        class="rounded-xl border border-black/15 px-4 py-2 text-sm dark:border-white/20"
        type="button"
        @click="exportLogs"
      >
        匯出去識別化 log
      </button>
    </header>

    <ol class="grid gap-4 lg:grid-cols-2">
      <li class="rounded-2xl border border-black/10 p-4 dark:border-white/10">
        <p class="text-xs font-semibold text-cyan-700 uppercase dark:text-cyan-300">Step 1 · ROM</p>
        <dl class="mt-3 grid gap-2 text-sm sm:grid-cols-2">
          <div>
            <dt class="opacity-55">檔案</dt>
            <dd class="break-all">{{ sourceFile.name }}</dd>
          </div>
          <div>
            <dt class="opacity-55">大小</dt>
            <dd>{{ formatBytes(sourceFile.size) }}</dd>
          </div>
          <div>
            <dt class="opacity-55">版本</dt>
            <dd>{{ version }}</dd>
          </div>
          <div>
            <dt class="opacity-55">Codename</dt>
            <dd class="font-mono">{{ codename }}</dd>
          </div>
          <div>
            <dt class="opacity-55">Integrity</dt>
            <dd>{{ integrityEvidence.status }}</dd>
          </div>
          <div>
            <dt class="opacity-55">模式</dt>
            <dd>{{ plan.mode }}</dd>
          </div>
          <div class="sm:col-span-2">
            <dt class="opacity-55">Canonical BAT</dt>
            <dd class="font-mono text-xs break-all">{{ plan.canonicalScript ?? '缺少' }}</dd>
          </div>
        </dl>
      </li>

      <li class="rounded-2xl border border-black/10 p-4 dark:border-white/10">
        <p class="text-xs font-semibold text-cyan-700 uppercase dark:text-cyan-300">
          Step 2 · 連接裝置
        </p>
        <div class="mt-3 grid gap-2 text-sm sm:grid-cols-3">
          <p>狀態：{{ connection.connected ? '已連接' : '未連接' }}</p>
          <p>Product：{{ connection.product ?? '尚未讀取' }}</p>
          <p>Mode：{{ connection.mode }}</p>
          <p>Bootloader：{{ connection.bootloaderState }}</p>
        </div>
        <div class="mt-4 flex flex-wrap gap-2">
          <button
            class="bg-brand-primary rounded-xl px-4 py-2 text-sm font-medium text-white disabled:opacity-40"
            :disabled="connection.connected || physicalState === 'connecting'"
            type="button"
            @click="connectDevice"
          >
            連接 Fastboot 裝置
          </button>
          <button
            class="rounded-xl border border-black/15 px-4 py-2 text-sm disabled:opacity-40 dark:border-white/20"
            :disabled="!connection.connected || busy"
            type="button"
            @click="disconnectDevice"
          >
            中斷連線
          </button>
        </div>
        <p class="mt-3 text-xs text-black/55 dark:text-white/55">
          WebUSB chooser 只會由上方按鈕的使用者手勢觸發；頁面載入與 watcher 不會要求 USB 權限。
        </p>
      </li>
    </ol>

    <section class="rounded-2xl border border-black/10 p-4 dark:border-white/10">
      <p class="text-xs font-semibold text-cyan-700 uppercase dark:text-cyan-300">
        Step 3 · 實體預檢與 Dry-run
      </p>
      <div class="mt-3 flex flex-wrap gap-2">
        <button
          class="rounded-xl border border-black/15 px-4 py-2 text-sm disabled:opacity-40 dark:border-white/20"
          :disabled="busy"
          type="button"
          @click="chooseExtractionDirectory"
        >
          {{ extractionDirectorySelected ? '重新選擇 ROM 工作目錄' : '選擇 ROM 工作目錄' }}
        </button>
        <button
          class="bg-brand-primary rounded-xl px-4 py-2 text-sm font-medium text-white disabled:opacity-40"
          :disabled="!canRunDryRun"
          type="button"
          @click="runDryRun"
        >
          執行裝置預檢與 Dry-run
        </button>
      </div>
      <p class="mt-3 text-sm" aria-live="polite">
        目前階段：<strong>{{ dryRunLabel }}</strong>
      </p>
      <p v-if="dryRunBusy" class="mt-2 text-xs text-black/55 dark:text-white/55">
        此階段只讀取 getvar、重新驗證檔案、提取必要 image 並建立固定計畫，不送出任何裝置寫入命令。
      </p>
      <ul
        v-if="readiness?.plan.blockingIssues.length"
        class="mt-3 space-y-1 text-sm text-red-700 dark:text-red-300"
      >
        <li v-for="issue in readiness.plan.blockingIssues" :key="issue">• {{ issue }}</li>
      </ul>
    </section>

    <section
      v-if="resolvedPlan"
      class="rounded-2xl border border-black/10 p-4 dark:border-white/10"
    >
      <p class="text-xs font-semibold text-cyan-700 uppercase dark:text-cyan-300">
        Step 4 · 計畫審查
      </p>
      <div class="mt-3 rounded-xl bg-cyan-50 p-4 text-sm dark:bg-cyan-950/40">
        <p class="font-semibold">本計畫已凍結</p>
        <p class="mt-1 font-mono text-xs break-all">Plan hash：{{ resolvedPlan.planHash }}</p>
      </div>
      <dl class="mt-4 grid gap-3 text-sm sm:grid-cols-3 lg:grid-cols-6">
        <div>
          <dt class="opacity-55">Product</dt>
          <dd>{{ readiness?.device.product ?? 'unknown' }}</dd>
        </div>
        <div>
          <dt class="opacity-55">總操作</dt>
          <dd>{{ operations.length }}</dd>
        </div>
        <div>
          <dt class="opacity-55">Flash</dt>
          <dd>{{ planSummary.flash }}</dd>
        </div>
        <div>
          <dt class="opacity-55">Erase</dt>
          <dd>{{ planSummary.erase }}</dd>
        </div>
        <div>
          <dt class="opacity-55">Format／wipe</dt>
          <dd>{{ planSummary.formatOrWipe }}</dd>
        </div>
        <div>
          <dt class="opacity-55">OEM／literal</dt>
          <dd>{{ planSummary.vendor }}</dd>
        </div>
        <div>
          <dt class="opacity-55">Set active</dt>
          <dd>{{ planSummary.setActive }}</dd>
        </div>
        <div>
          <dt class="opacity-55">Reboot</dt>
          <dd>{{ planSummary.reboot }}</dd>
        </div>
        <div>
          <dt class="opacity-55">Image bytes</dt>
          <dd>{{ formatBytes(resolvedPlan.totalImageBytes) }}</dd>
        </div>
        <div>
          <dt class="opacity-55">Userdata</dt>
          <dd>{{ plan.effects.wipesUserdata ? '會變更' : '未辨識到變更' }}</dd>
        </div>
        <div>
          <dt class="opacity-55">Metadata</dt>
          <dd>{{ plan.effects.wipesMetadata ? '會變更' : '未辨識到變更' }}</dd>
        </div>
        <div>
          <dt class="opacity-55">Boot chain</dt>
          <dd>{{ plan.effects.flashesCriticalPartitions ? '涉及' : '未辨識到' }}</dd>
        </div>
      </dl>
      <details class="mt-4">
        <summary class="cursor-pointer text-sm font-medium">
          展開完整 immutable operation 清單
        </summary>
        <label class="mt-3 block text-sm"
          >分區／類型篩選<input
            v-model="operationFilter"
            class="mt-1 block w-full rounded-lg border border-black/15 bg-white px-3 py-2 dark:border-white/20 dark:bg-black/30"
            list="physical-operation-filters"
        /></label>
        <datalist id="physical-operation-filters">
          <option v-for="type in operationTypes" :key="type" :value="type" />
        </datalist>
        <div class="mt-3 overflow-x-auto">
          <table class="min-w-full text-left text-xs">
            <thead>
              <tr class="border-b border-black/10 dark:border-white/10">
                <th class="p-2">#</th>
                <th class="p-2">類型</th>
                <th class="p-2">腳本／實際分區</th>
                <th class="p-2">映像／大小</th>
                <th class="p-2">Literal／風險</th>
                <th class="p-2">來源</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="item in visibleOperations"
                :key="`${item.index}-${item.operation.type}`"
                class="border-b border-black/5 dark:border-white/5"
              >
                <td class="p-2">{{ item.index + 1 }}</td>
                <td class="p-2">{{ item.operation.type }}</td>
                <td class="p-2 font-mono">
                  {{
                    item.partition
                      ? `${item.partition.scriptPartition} → ${item.partition.transportPartition}`
                      : '—'
                  }}
                </td>
                <td class="p-2 font-mono">
                  <template v-if="item.operation.type === 'flash'"
                    >{{ item.operation.archivePath }}<br />{{
                      formatBytes(item.imageSize)
                    }}</template
                  ><template v-else>—</template>
                </td>
                <td class="p-2 font-mono">
                  <template v-if="item.operation.type === 'fastboot-command'"
                    >{{ item.operation.rawCommand }}<br />{{ item.operation.risk }}</template
                  ><template v-else>—</template>
                </td>
                <td class="p-2 font-mono">{{ operationSource(item.operation) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <button
          v-if="operationLimit < filteredOperations.length"
          class="mt-3 text-sm underline"
          type="button"
          @click="operationLimit += 20"
        >
          顯示更多（尚有 {{ filteredOperations.length - operationLimit }} 項）
        </button>
      </details>
    </section>

    <section
      v-if="resolvedPlan"
      class="rounded-2xl border border-red-200 bg-red-50/60 p-4 dark:border-red-900 dark:bg-red-950/30"
    >
      <p class="text-xs font-semibold text-red-700 uppercase dark:text-red-300">Step 5 · 確認</p>
      <div
        v-if="integrityEvidence.status === 'reference-unavailable'"
        class="mt-3 rounded-xl border border-amber-400 bg-amber-50 p-4 text-sm dark:border-amber-700 dark:bg-amber-950/50"
      >
        <p class="font-semibold">可信校驗值未提供</p>
        <p class="mt-1 break-all">MD5：{{ integrityEvidence.calculatedMd5 }}</p>
        <p class="mt-1 break-all">SHA-256：{{ integrityEvidence.calculatedSha256 }}</p>
        <template v-if="featureFlags.allowUnverifiedRomOverride">
          <label class="mt-3 flex gap-2"
            ><input v-model="unverifiedAcknowledged" type="checkbox" /><span
              >我了解沒有可信 checksum。</span
            ></label
          >
          <label class="mt-2 flex gap-2"
            ><input v-model="localHashesAcknowledged" type="checkbox" /><span
              >我了解本機 hash 不代表官方驗證成功。</span
            ></label
          >
          <label class="mt-2 flex gap-2"
            ><input v-model="deviceRiskAcknowledged" type="checkbox" /><span
              >我接受未驗證 ROM 風險，且不執行重新鎖定。</span
            ></label
          >
          <input
            v-model="unverifiedCodename"
            class="mt-3 w-full rounded-lg border border-amber-400 bg-white px-3 py-2 font-mono dark:bg-black/30"
            :placeholder="codename"
          />
        </template>
        <p v-else class="mt-2 font-medium">此建置未啟用未驗證 ROM 人工授權。</p>
      </div>
      <label class="mt-4 flex items-start gap-3 text-sm"
        ><input v-model="generalConfirmed" class="mt-1" type="checkbox" /><span
          >我確認選擇的 ROM 與目前裝置相符，並將依 canonical flash_all.bat
          的原始順序執行此固定計畫。</span
        ></label
      >
      <label
        v-if="hasDestructiveOperations"
        class="mt-3 flex items-start gap-3 text-sm text-red-800 dark:text-red-200"
        ><input v-model="destructiveConfirmed" class="mt-1" type="checkbox" /><span
          >我了解此計畫會清除或覆寫裝置資料。</span
        ></label
      >
      <label
        v-if="vendorCommands.length"
        class="mt-3 flex items-start gap-3 text-sm text-amber-900 dark:text-amber-100"
        ><input v-model="vendorCommandsConfirmed" class="mt-1" type="checkbox" /><span
          >我確認依 canonical BAT 執行以下廠商 Fastboot 指令：<strong
            v-for="item in vendorCommands"
            :key="item.index"
            class="block font-mono"
            >fastboot
            {{
              item.operation.type === 'fastboot-command' ? item.operation.rawCommand : ''
            }}</strong
          ></span
        ></label
      >
      <label
        v-if="hasBootloaderStateChanges"
        class="mt-3 flex items-start gap-3 text-sm text-red-800 dark:text-red-200"
        ><input v-model="bootloaderStateConfirmed" class="mt-1" type="checkbox" /><span
          >我明確確認此固定計畫包含 Bootloader lock／unlock 類操作。</span
        ></label
      >
      <label
        v-if="hasModeTransitions"
        class="mt-3 flex items-start gap-3 text-sm text-red-800 dark:text-red-200"
        ><input v-model="modeTransitionConfirmed" class="mt-1" type="checkbox" /><span
          >我明確確認此固定計畫包含 EDL 或其他特殊模式切換。</span
        ></label
      >
      <div
        v-if="validationModeEnabled"
        class="mt-4 rounded-xl border border-violet-300 bg-violet-50 p-4 text-sm dark:border-violet-800 dark:bg-violet-950/40"
      >
        <p class="font-semibold">Developer validation mode</p>
        <p class="mt-1 text-xs">
          只能選取 immutable plan 中既有 operation；不代表完整刷機流程已驗證。
        </p>
        <select
          v-model="validationScope"
          class="mt-3 w-full rounded-lg border border-black/15 bg-white px-3 py-2 dark:bg-black/30"
        >
          <option value="full-plan">完整計畫</option>
          <option value="stop-before">執行到指定 operation 前停止</option>
          <option value="single-operation">只執行指定 operation</option>
        </select>
        <select
          v-if="validationScope !== 'full-plan'"
          v-model.number="validationOperationIndex"
          class="mt-2 w-full rounded-lg border border-black/15 bg-white px-3 py-2 font-mono text-xs dark:bg-black/30"
        >
          <option v-for="item in operations" :key="item.index" :value="item.index">
            #{{ item.index + 1 }} {{ operationLabel(item.operation) }}
          </option>
        </select>
      </div>
      <p
        v-if="readiness?.plan.executionBlockingIssues.length"
        class="mt-4 text-sm text-amber-800 dark:text-amber-200"
      >
        Runtime capability：{{ readiness.plan.executionBlockingIssues.join('；') }}
      </p>
    </section>

    <section
      v-if="resolvedPlan"
      class="rounded-2xl border border-black/10 p-4 dark:border-white/10"
    >
      <p class="text-xs font-semibold text-cyan-700 uppercase dark:text-cyan-300">Step 6 · 執行</p>
      <button
        v-if="physicalExecutionEnabled"
        class="mt-3 rounded-xl bg-red-700 px-5 py-2.5 text-sm font-medium text-white disabled:opacity-40"
        :disabled="!canExecute"
        type="button"
        @click="startExecution"
      >
        開始刷入
      </button>
      <p
        v-else
        class="mt-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100"
      >
        實體刷寫功能目前尚未在此建置中開放。Dry-run 與計畫審查不會送出寫入命令。
      </p>
      <div
        v-if="
          [
            'flashing',
            'reconnecting',
            'cancel-requested',
            'completed',
            'stopped',
            'failed'
          ].includes(physicalState)
        "
        class="mt-4 rounded-xl bg-black/5 p-4 text-sm dark:bg-white/5"
        aria-live="polite"
      >
        <div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <p>
            目前操作：{{
              execution.currentOperationIndex === null ? '—' : execution.currentOperationIndex + 1
            }}
            / {{ execution.totalOperations }}
          </p>
          <p>類型：{{ operationLabel(execution.currentOperation) }}</p>
          <p>
            映像進度：{{
              execution.partitionProgress
                ? `${execution.partitionProgress.percent.toFixed(1)}%`
                : '等待 OKAY'
            }}
          </p>
          <p>經過時間：{{ formatElapsed(execution.elapsedMs) }}</p>
        </div>
        <div class="mt-3 h-2 overflow-hidden rounded-full bg-black/10">
          <div
            class="bg-brand-primary h-full"
            :style="{ width: `${physicalState === 'completed' ? 100 : overallProgress}%` }"
          ></div>
        </div>
        <p class="mt-2 text-xs">
          整體進度：{{
            physicalState === 'completed' ? '100.0' : overallProgress.toFixed(1)
          }}%；收到目前 operation 的成功回覆後才計入完成。
        </p>
        <button
          v-if="physicalState === 'flashing'"
          class="mt-3 rounded-xl border border-red-300 px-4 py-2 text-sm text-red-800 dark:border-red-800 dark:text-red-200"
          type="button"
          @click="store.requestCancel"
        >
          目前操作完成後停止
        </button>
        <p
          v-if="physicalState === 'cancel-requested'"
          class="mt-3 font-medium text-amber-800 dark:text-amber-200"
        >
          已要求停止。正在等待目前 Fastboot 操作完成。請勿拔除 USB。
        </p>
        <div v-if="physicalState === 'reconnecting'" class="mt-3">
          <p>
            裝置正在切換至 {{ reconnectTarget }}。等待裝置重新出現在 USB 清單後，由按鈕重新授權。
          </p>
          <button
            class="mt-2 rounded-xl border border-black/15 px-4 py-2 dark:border-white/20"
            type="button"
            @click="reconnectDevice"
          >
            重新連接裝置
          </button>
        </div>
        <p
          v-if="physicalState === 'completed'"
          class="mt-3 font-medium text-green-700 dark:text-green-300"
        >
          Fastboot 計畫已全部取得成功回覆。裝置首次開機可能需要較長時間。
        </p>
        <p
          v-if="physicalState === 'stopped'"
          class="mt-3 font-medium text-amber-800 dark:text-amber-200"
        >
          已在目前 operation 完成後停止；後續 operation 未執行。
        </p>
        <p
          v-if="physicalState === 'failed'"
          class="mt-3 font-medium text-red-800 dark:text-red-200"
        >
          刷寫已停止。裝置可能處於部分刷寫狀態；不要自動鎖定 Bootloader。
        </p>
      </div>
    </section>

    <p
      v-if="wakeLockWarning"
      class="rounded-xl bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100"
    >
      {{ wakeLockWarning }}
    </p>
    <div
      v-if="localError || errorMessage"
      class="rounded-xl bg-red-50 p-4 text-sm text-red-900 dark:bg-red-950 dark:text-red-100"
    >
      <p>{{ localError ?? errorMessage }}</p>
      <p v-if="errorCategory" class="mt-1 font-mono text-xs">category: {{ errorCategory }}</p>
      <button
        v-if="errorCategory === 'rom-identity-changed'"
        class="mt-2 underline"
        type="button"
        @click="emit('evidenceInvalidated')"
      >
        重新分析 TGZ
      </button>
    </div>
    <details
      v-if="preflight"
      class="rounded-xl border border-black/10 p-4 text-sm dark:border-white/10"
    >
      <summary class="cursor-pointer font-medium">裝置預檢技術資料</summary>
      <dl class="mt-3 grid gap-2 sm:grid-cols-3">
        <div v-for="(value, name) in preflight.identity.variables" :key="name">
          <dt class="font-mono text-xs opacity-55">{{ name }}</dt>
          <dd class="break-all">{{ value ?? 'unsupported' }}</dd>
        </div>
      </dl>
    </details>
  </section>
</template>
