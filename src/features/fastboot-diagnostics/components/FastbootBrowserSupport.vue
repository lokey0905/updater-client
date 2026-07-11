<script setup lang="ts">
import type { FastbootBrowserCapabilities } from '../types'

defineProps<{
  browser: FastbootBrowserCapabilities
  checked: boolean
}>()

defineEmits<{
  check: []
}>()
</script>

<template>
  <section class="rounded-2xl border border-black/10 p-4 dark:border-white/10">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 class="font-medium">瀏覽器支援</h2>
        <p class="mt-1 text-sm text-black/60 dark:text-white/60">
          WebUSB 必須在 Chromium 系列瀏覽器的安全環境中使用。
        </p>
      </div>
      <button
        class="rounded-xl border border-black/15 px-4 py-2 text-sm font-medium hover:bg-black/5 dark:border-white/20 dark:hover:bg-white/5"
        type="button"
        @click="$emit('check')"
      >
        檢查瀏覽器支援
      </button>
    </div>

    <dl v-if="checked" class="mt-4 grid gap-3 text-sm sm:grid-cols-2">
      <div class="rounded-xl bg-black/5 p-3 dark:bg-white/5">
        <dt class="text-black/55 dark:text-white/55">WebUSB</dt>
        <dd class="mt-1 font-medium">{{ browser.webUsbSupported ? '支援' : '不支援' }}</dd>
      </div>
      <div class="rounded-xl bg-black/5 p-3 dark:bg-white/5">
        <dt class="text-black/55 dark:text-white/55">安全環境</dt>
        <dd class="mt-1 font-medium">{{ browser.secureContext ? '是' : '否' }}</dd>
      </div>
    </dl>
  </section>
</template>
