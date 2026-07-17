<script setup lang="ts">
import { computed } from 'vue'

import type { RomIntegrityStatus } from '@/core/download/RomIntegrity'

import type { RomArchiveProcessingProgress } from '../../package/services/RomArchiveProcessingPipeline'
import type {
  XiaomiArchiveUiStatus,
  XiaomiPlanUiStatus,
  XiaomiScriptsUiStatus
} from '../../package/stores/xiaomiPackageInspection'
import type { XiaomiTgzInspectorProgress } from '../../package/types'
import { getXiaomiOperationKey } from '../services/scriptSemanticDiff'
import type { XiaomiFlashOperation, XiaomiFlashPlan, XiaomiFlashPlanMode } from '../types'

const props = defineProps<{
  filename: string
  status: 'idle' | 'inspecting' | 'ready' | 'error'
  progress: XiaomiTgzInspectorProgress
  plans: XiaomiFlashPlan[]
  selectedMode: XiaomiFlashPlanMode | null
  errorMessage: string | null
  processingProgress: RomArchiveProcessingProgress | null
  integrityStatus: RomIntegrityStatus | null
  archiveStatus: XiaomiArchiveUiStatus
  scriptsStatus: XiaomiScriptsUiStatus
  planStatus: XiaomiPlanUiStatus
}>()

const emit = defineEmits<{
  inspect: []
  cancel: []
  selectMode: [mode: XiaomiFlashPlanMode]
}>()

const modes: Array<{
  mode: XiaomiFlashPlanMode
  title: string
  expectedScript: string
}> = [
  { mode: 'clean-all', title: '清除全部', expectedScript: 'flash_all.bat' },
  {
    mode: 'save-user-data',
    title: '保留使用者資料',
    expectedScript: 'flash_all_except_storage.bat'
  },
  {
    mode: 'clean-all-and-lock',
    title: '清除全部並鎖定',
    expectedScript: 'flash_all_lock.bat'
  }
]

const modeCards = computed(() =>
  modes.map((mode) => ({
    ...mode,
    plan: props.plans.find((plan) => plan.mode === mode.mode) ?? null
  }))
)

function flattenOperations(operations: XiaomiFlashOperation[]): XiaomiFlashOperation[] {
  return operations.flatMap((operation) =>
    operation.type === 'conditional'
      ? [operation, ...flattenOperations(operation.then), ...flattenOperations(operation.else)]
      : [operation]
  )
}

function count(plan: XiaomiFlashPlan, type: XiaomiFlashOperation['type']): number {
  return flattenOperations(plan.operations).filter((operation) => operation.type === type).length
}

function visibleIssues(plan: XiaomiFlashPlan) {
  return plan.issues.filter(
    (issue) =>
      issue.classification !== 'verified-no-op' &&
      issue.classification !== 'script-semantic-difference'
  )
}

function blockingIssues(plan: XiaomiFlashPlan) {
  return [
    ...plan.issues.filter((issue) => issue.blocking),
    ...plan.vendorCommandWarnings.filter((warning) => warning.blocking)
  ]
}

function crossPlatformWarnings(plan: XiaomiFlashPlan) {
  return plan.issues.filter((issue) => issue.classification === 'script-semantic-difference')
}

function oemCommandCount(plan: XiaomiFlashPlan): number {
  return flattenOperations(plan.operations).filter(
    (operation) => operation.type === 'fastboot-command' && operation.namespace === 'oem'
  ).length
}

function parserEvidence(plan: XiaomiFlashPlan) {
  return (plan.lineClassifications ?? []).filter(
    (entry) => entry.classification !== 'device-operation'
  )
}
</script>

<template>
  <section
    class="rounded-3xl border border-black/10 bg-white p-6 shadow-sm dark:border-white/10 dark:bg-white/5"
  >
    <div class="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
      <div>
        <h2 class="text-xl font-medium">TGZ 與 flash_all 預覽</h2>
        <p class="mt-1 font-mono text-xs break-all text-black/50 dark:text-white/50">
          {{ filename }}
        </p>
      </div>
      <div class="flex gap-2">
        <button
          class="bg-brand-primary rounded-xl px-5 py-2.5 text-sm font-medium text-white disabled:opacity-60"
          :disabled="status === 'inspecting'"
          type="button"
          @click="emit('inspect')"
        >
          {{ status === 'ready' ? '重新掃描 TGZ' : '掃描 TGZ 並建立預覽' }}
        </button>
        <button
          v-if="status === 'inspecting'"
          class="rounded-xl px-4 py-2.5 text-sm underline"
          type="button"
          @click="emit('cancel')"
        >
          取消
        </button>
      </div>
    </div>

    <p v-if="status === 'inspecting'" class="mt-4 text-sm" aria-live="polite">
      壓縮檔讀取 {{ processingProgress?.percent.toFixed(1) ?? '0.0' }}%；已掃描
      {{ progress.entriesScanned }} 個 entry；目前：{{ progress.currentPath ?? '解壓縮中' }}
    </p>
    <dl class="mt-4 grid gap-2 text-xs sm:grid-cols-4" aria-label="ROM 分析狀態">
      <div class="rounded-lg bg-black/5 px-3 py-2 dark:bg-white/5">
        <dt class="opacity-60">Integrity</dt>
        <dd>{{ integrityStatus ?? (status === 'inspecting' ? 'hashing' : 'not-calculated') }}</dd>
      </div>
      <div class="rounded-lg bg-black/5 px-3 py-2 dark:bg-white/5">
        <dt class="opacity-60">Archive</dt>
        <dd>{{ archiveStatus }}</dd>
      </div>
      <div class="rounded-lg bg-black/5 px-3 py-2 dark:bg-white/5">
        <dt class="opacity-60">Scripts</dt>
        <dd>{{ scriptsStatus }}</dd>
      </div>
      <div class="rounded-lg bg-black/5 px-3 py-2 dark:bg-white/5">
        <dt class="opacity-60">Plan</dt>
        <dd>{{ planStatus }}</dd>
      </div>
    </dl>
    <p
      v-if="errorMessage"
      class="mt-4 rounded-xl bg-red-50 p-4 text-sm text-red-900 dark:bg-red-950 dark:text-red-100"
    >
      {{ errorMessage }}
    </p>

    <div v-if="status === 'ready'" class="mt-6 grid gap-4 lg:grid-cols-3">
      <article
        v-for="card in modeCards"
        :key="card.mode"
        class="rounded-2xl border p-4"
        :class="
          selectedMode === card.mode
            ? 'border-brand-primary bg-brand-light/40 dark:bg-brand-dark/30'
            : 'border-black/10 dark:border-white/10'
        "
      >
        <h3 class="font-medium">{{ card.title }}</h3>
        <p class="mt-1 font-mono text-xs text-black/50 dark:text-white/50">
          {{ card.plan?.canonicalScript ?? card.expectedScript }}
        </p>

        <template v-if="card.plan">
          <dl class="mt-4 grid grid-cols-2 gap-2 text-sm">
            <div>
              <dt class="text-black/50 dark:text-white/50">刷入分區</dt>
              <dd>{{ count(card.plan, 'flash') }}</dd>
            </div>
            <div>
              <dt class="text-black/50 dark:text-white/50">清除分區</dt>
              <dd>{{ count(card.plan, 'erase') + count(card.plan, 'format') }}</dd>
            </div>
            <div>
              <dt class="text-black/50 dark:text-white/50">Userdata</dt>
              <dd>
                {{
                  card.plan.effects.wipesUserdata
                    ? '會清除或覆寫'
                    : '腳本未包含 userdata wipe／覆寫'
                }}
              </dd>
            </div>
            <div>
              <dt class="text-black/50 dark:text-white/50">Metadata</dt>
              <dd>{{ card.plan.effects.wipesMetadata ? '會清除' : '未清除' }}</dd>
            </div>
            <div>
              <dt class="text-black/50 dark:text-white/50">Bootloader</dt>
              <dd>{{ card.plan.effects.locksBootloader ? '包含鎖定' : '不鎖定' }}</dd>
            </div>
            <div>
              <dt class="text-black/50 dark:text-white/50">Boot chain</dt>
              <dd>{{ card.plan.effects.flashesCriticalPartitions ? '涉及' : '未涉及' }}</dd>
            </div>
            <div>
              <dt class="text-black/50 dark:text-white/50">Blocking issues</dt>
              <dd>{{ blockingIssues(card.plan).length }}</dd>
            </div>
            <div>
              <dt class="text-black/50 dark:text-white/50">OEM command</dt>
              <dd>{{ oemCommandCount(card.plan) }}</dd>
            </div>
            <div>
              <dt class="text-black/50 dark:text-white/50">Slot effect</dt>
              <dd>{{ card.plan.effects.changesSlot ? '會變更' : '不變更' }}</dd>
            </div>
            <div>
              <dt class="text-black/50 dark:text-white/50">遺失 image</dt>
              <dd>{{ card.plan.missingFiles.length }}</dd>
            </div>
          </dl>
          <p
            class="mt-4 rounded-lg px-3 py-2 text-sm font-medium"
            :class="
              card.plan.executable
                ? 'bg-green-50 text-green-800 dark:bg-green-950 dark:text-green-100'
                : 'bg-red-50 text-red-800 dark:bg-red-950 dark:text-red-100'
            "
          >
            {{
              card.plan.executable
                ? '計畫已解析，可進入裝置預檢'
                : '計畫尚有阻擋項目，不能進入裝置預檢'
            }}
          </p>
          <details
            v-if="
              visibleIssues(card.plan).length ||
              crossPlatformWarnings(card.plan).length ||
              card.plan.vendorCommandWarnings.length ||
              parserEvidence(card.plan).length
            "
            class="mt-3 rounded-xl border border-black/10 p-3 text-xs dark:border-white/10"
          >
            <summary class="cursor-pointer font-medium">進階腳本詳細資料</summary>
            <div v-if="parserEvidence(card.plan).length" class="mt-3">
              <p class="font-medium">Recognized guards / ignored host lines</p>
              <ul class="mt-2 max-h-40 space-y-1 overflow-auto">
                <li
                  v-for="entry in parserEvidence(card.plan).slice(0, 20)"
                  :key="`${entry.sourceScript}-${entry.sourceLineStart}-${entry.classification}`"
                >
                  [{{ entry.classification }}] {{ entry.sourceScript }} #{{
                    entry.sourceLineStart
                  }}–{{ entry.sourceLineEnd }}：{{ entry.reason }}
                </li>
              </ul>
            </div>
            <details
              v-if="visibleIssues(card.plan).length"
              class="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-950 dark:bg-amber-950 dark:text-amber-100"
            >
              <summary class="cursor-pointer font-medium">
                查看腳本解析與差異（{{ visibleIssues(card.plan).length }}）
              </summary>
              <ol class="mt-2 max-h-52 space-y-2 overflow-auto pl-4">
                <li
                  v-for="issue in visibleIssues(card.plan).slice(0, 12)"
                  :key="`${issue.sourceScript}-${issue.sourceLineStart}-${issue.blockType}-${issue.reason}`"
                >
                  <span class="font-medium">[{{ issue.severity }}] {{ issue.reason }}</span>
                  <span class="mt-0.5 block opacity-75">
                    {{ issue.sourceScript }}：第 {{ issue.sourceLineStart || '—' }}–{{
                      issue.sourceLineEnd || '—'
                    }}
                    行
                  </span>
                  <code class="mt-0.5 block break-all opacity-75">{{
                    issue.rawLines.join('\n')
                  }}</code>
                </li>
              </ol>
              <p v-if="visibleIssues(card.plan).length > 12" class="mt-2 opacity-75">
                另有 {{ visibleIssues(card.plan).length - 12 }} 筆未展開。
              </p>
            </details>
            <div
              v-if="crossPlatformWarnings(card.plan).length"
              class="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100"
            >
              <p class="font-medium">
                Cross-platform script warnings：{{ crossPlatformWarnings(card.plan).length }}（最高
                {{ card.plan.shellDiff.severity }}）
              </p>
              <p class="mt-1">
                執行來源固定為 canonical BAT；SH 只供人工審查，不會增加、刪除或重新排序 BAT
                execution plan。
              </p>
              <ul class="mt-2 space-y-1">
                <li
                  v-for="warning in crossPlatformWarnings(card.plan).slice(0, 12)"
                  :key="`${warning.sourceScript}-${warning.sourceLineStart}-${warning.blockType}`"
                >
                  [{{ warning.severity }}] {{ warning.semanticClassification ?? 'summary' }}：{{
                    warning.reason
                  }}
                </li>
              </ul>
              <ul class="mt-2 space-y-1 font-mono">
                <li
                  v-for="entry in card.plan.shellDiff.onlyInBatch"
                  :key="`bat-${entry.index}-${entry.key}`"
                >
                  僅 BAT #{{ entry.index + 1 }}：{{ getXiaomiOperationKey(entry.operation) }}
                </li>
                <li
                  v-for="entry in card.plan.shellDiff.onlyInShell"
                  :key="`sh-${entry.index}-${entry.key}`"
                >
                  僅 SH #{{ entry.index + 1 }}：{{ getXiaomiOperationKey(entry.operation) }}
                </li>
                <li
                  v-for="entry in card.plan.shellDiff.reordered.slice(0, 8)"
                  :key="`order-${entry.key}`"
                >
                  順序：{{ entry.key }}（BAT #{{ entry.batchIndex + 1 }}／SH #{{
                    entry.shellIndex + 1
                  }}）
                </li>
              </ul>
            </div>
            <div
              v-if="card.plan.vendorCommandWarnings.length"
              class="mt-3 rounded-xl border border-orange-300 bg-orange-50 p-3 text-xs text-orange-950 dark:border-orange-700 dark:bg-orange-950 dark:text-orange-100"
            >
              <p class="font-medium">
                Vendor command warnings：{{ card.plan.vendorCommandWarnings.length }}
              </p>
              <ul class="mt-2 space-y-1">
                <li
                  v-for="warning in card.plan.vendorCommandWarnings"
                  :key="`${warning.operationKey}-${warning.sourceScript}-${warning.sourceLine}`"
                >
                  [{{ warning.severity }}] {{ warning.rawCommand }}：{{ warning.reason }}
                </li>
              </ul>
            </div>
          </details>
          <button
            class="mt-3 w-full rounded-xl border border-black/15 px-4 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40 dark:border-white/20"
            :disabled="!card.plan.executable"
            type="button"
            @click="emit('selectMode', card.mode)"
          >
            {{ selectedMode === card.mode ? '已選擇此模式' : '選擇此模式' }}
          </button>
        </template>
        <p v-else class="mt-4 text-sm text-red-700 dark:text-red-300">TGZ 中未找到此模式腳本。</p>
      </article>
    </div>

    <p class="mt-5 text-xs text-black/50 dark:text-white/50">
      此區只建立預覽，不會載入 fastboot.js、不會要求 USB 權限，也不會執行任何命令。
    </p>
  </section>
</template>
