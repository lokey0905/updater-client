<template>
  <main
    class="min-h-full bg-gradient-to-b from-cyan-50/60 to-transparent px-4 py-8 sm:px-6 lg:px-10 dark:from-cyan-950/20"
  >
    <div class="mx-auto max-w-6xl space-y-6">
      <nav aria-label="主要功能">
        <RouterLink
          class="text-sm font-medium text-cyan-800 underline underline-offset-4 dark:text-cyan-200"
          :to="{ name: 'xiaomi_rom_catalog' }"
        >
          返回 Xiaomi ROM 瀏覽器
        </RouterLink>
      </nav>
      <FastbootDiagnosticPanel />
    </div>
  </main>
</template>

<script setup lang="ts">
import FastbootDiagnosticPanel from '../components/FastbootDiagnosticPanel.vue'
</script>
