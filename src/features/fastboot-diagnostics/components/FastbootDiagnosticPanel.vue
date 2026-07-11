<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { computed, onBeforeUnmount } from 'vue'

import { useFastbootDiagnosticsStore } from '../stores/fastbootDiagnostics'
import FastbootBrowserSupport from './FastbootBrowserSupport.vue'
import FastbootVariableTable from './FastbootVariableTable.vue'

const store = useFastbootDiagnosticsStore()
const { status, connected, browserChecked, browser, report, variables, errorCode, errorMessage } =
  storeToRefs(store)

const busy = computed(() => status.value === 'connecting' || status.value === 'probing')
const canExport = computed(() => report.value !== null || variables.value.length > 0)

function exportJson(): void {
  const url = URL.createObjectURL(store.exportDiagnosticJson())
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `fastboot-readonly-diagnostic-${new Date().toISOString()}.json`
  anchor.click()
  URL.revokeObjectURL(url)
}

onBeforeUnmount(() => {
  void store.reset()
})
</script>

<template>
  <section
    class="space-y-6 rounded-3xl border border-cyan-200 bg-white p-6 shadow-sm dark:border-cyan-900 dark:bg-white/5"
  >
    <div>
      <p class="text-xs font-semibold tracking-widest text-cyan-700 uppercase dark:text-cyan-300">
        Read-only Fastboot probe
      </p>
      <h1 class="mt-2 text-2xl font-medium">實體 Fastboot 唯讀診斷</h1>
      <p
        class="mt-3 rounded-xl bg-cyan-50 px-4 py-3 text-sm text-cyan-950 dark:bg-cyan-950/50 dark:text-cyan-100"
      >
        此功能只會讀取 Fastboot 變數，不會刷入、清除、格式化、重新啟動或鎖定裝置。
      </p>
    </div>

    <FastbootBrowserSupport
      :browser="browser"
      :checked="browserChecked"
      @check="store.checkBrowserSupport"
    />

    <div class="flex flex-wrap gap-3">
      <button
        class="bg-brand-primary rounded-xl px-5 py-2.5 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-40"
        :disabled="busy || connected"
        type="button"
        @click="store.connect"
      >
        連接 Fastboot 裝置
      </button>
      <button
        class="rounded-xl border border-black/15 px-5 py-2.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40 dark:border-white/20"
        :disabled="busy || !connected"
        type="button"
        @click="store.readDeviceInformation"
      >
        讀取裝置資訊
      </button>
      <button
        class="rounded-xl border border-black/15 px-5 py-2.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40 dark:border-white/20"
        :disabled="busy || !connected || !report"
        type="button"
        @click="store.readDeviceInformation"
      >
        重新讀取
      </button>
      <button
        class="rounded-xl border border-black/15 px-5 py-2.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40 dark:border-white/20"
        :disabled="!connected && !busy"
        type="button"
        @click="store.disconnect"
      >
        中斷連線
      </button>
      <button
        class="rounded-xl border border-black/15 px-5 py-2.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40 dark:border-white/20"
        :disabled="!canExport"
        type="button"
        @click="exportJson"
      >
        匯出診斷 JSON
      </button>
    </div>

    <p v-if="busy" class="text-sm" aria-live="polite">
      {{
        status === 'connecting'
          ? '正在等待使用者選擇 Fastboot 裝置…'
          : '正在逐項讀取 Fastboot 變數…'
      }}
    </p>

    <p
      v-if="errorMessage"
      class="rounded-xl bg-red-50 p-4 text-sm text-red-900 dark:bg-red-950/50 dark:text-red-100"
      role="alert"
    >
      {{ errorMessage }}
      <span v-if="errorCode" class="ml-2 font-mono text-xs">({{ errorCode }})</span>
    </p>

    <section v-if="report" class="rounded-2xl bg-black/5 p-4 dark:bg-white/5">
      <h2 class="font-medium">診斷摘要</h2>
      <dl class="mt-3 grid gap-3 text-sm sm:grid-cols-3">
        <div>
          <dt class="text-black/55 dark:text-white/55">Product</dt>
          <dd class="mt-1 font-mono">{{ report.product }}</dd>
        </div>
        <div>
          <dt class="text-black/55 dark:text-white/55">模式</dt>
          <dd class="mt-1">{{ report.mode }}</dd>
        </div>
        <div>
          <dt class="text-black/55 dark:text-white/55">Bootloader</dt>
          <dd class="mt-1">{{ report.bootloaderState }}</dd>
        </div>
      </dl>
    </section>

    <FastbootVariableTable v-if="variables.length > 0" :variables="variables" />
  </section>
</template>
