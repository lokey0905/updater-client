<script setup lang="ts">
defineProps<{
  message: string
}>()

defineEmits<{
  retry: []
}>()
</script>

<template>
  <section
    class="rounded-3xl border border-red-300 bg-red-50 p-6 text-red-900 dark:border-red-900 dark:bg-red-950/40 dark:text-red-100"
    role="alert"
  >
    <h2 class="text-lg font-medium">ROM 查詢失敗</h2>
    <p class="mt-2">{{ message }}</p>
    <button
      class="mt-4 rounded-xl border border-current px-4 py-2 text-sm font-medium hover:bg-red-100 dark:hover:bg-red-900/50"
      type="button"
      @click="$emit('retry')"
    >
      再試一次
    </button>
  </section>
</template>
