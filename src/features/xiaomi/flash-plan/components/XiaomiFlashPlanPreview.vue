<script setup lang="ts">
import { computed } from 'vue'

import type { XiaomiTgzInspectorProgress } from '../../package/types'
import type { XiaomiFlashPlan, XiaomiFlashPlanMode } from '../types'

const props = defineProps<{
  filename: string
  status: 'idle' | 'inspecting' | 'ready' | 'error'
  progress: XiaomiTgzInspectorProgress
  plans: XiaomiFlashPlan[]
  selectedMode: XiaomiFlashPlanMode | null
  errorMessage: string | null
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

function count(plan: XiaomiFlashPlan, type: XiaomiFlashPlan['operations'][number]['type']): number {
  return plan.operations.filter((operation) => operation.type === type).length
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
      已掃描 {{ progress.entriesScanned }} 個 entry；目前：{{ progress.currentPath ?? '解壓縮中' }}
    </p>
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
          {{ card.plan?.sourceScript ?? card.expectedScript }}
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
                {{ card.plan.effects.wipesUserdata ? '腳本包含 wipe' : '腳本未包含 userdata wipe' }}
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
              <dt class="text-black/50 dark:text-white/50">未知命令</dt>
              <dd>{{ card.plan.unsupportedLines.length }}</dd>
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
            {{ card.plan.executable ? '預覽計畫通過靜態檢查' : '計畫不可執行' }}
          </p>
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
