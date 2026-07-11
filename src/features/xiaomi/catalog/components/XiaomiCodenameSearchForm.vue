<script setup lang="ts">
const props = defineProps<{
  modelValue: string
  loading: boolean
  validationMessage?: string | null
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
  submit: [value: string]
  example: []
}>()

function onInput(event: Event): void {
  emit('update:modelValue', (event.target as HTMLInputElement).value)
}

function onSubmit(): void {
  if (!props.loading) emit('submit', props.modelValue)
}
</script>

<template>
  <section
    class="rounded-3xl border border-black/10 bg-white p-6 shadow-sm sm:p-8 dark:border-white/10 dark:bg-white/5"
  >
    <div class="mb-6">
      <p class="text-brand-primary mb-2 text-sm font-medium tracking-wide">WEB FLASHER · PHASE 1</p>
      <h1 class="text-3xl font-medium tracking-tight sm:text-4xl">Xiaomi Fastboot ROM</h1>
      <p class="mt-3 max-w-2xl text-black/60 dark:text-white/60">
        輸入裝置 codename 以查詢完整 Fastboot ROM 歷史版本
      </p>
    </div>

    <form class="space-y-3" novalidate @submit.prevent="onSubmit">
      <label class="block text-sm font-medium" for="xiaomi-codename"> 裝置代號（codename） </label>
      <div class="flex flex-col gap-3 sm:flex-row">
        <input
          id="xiaomi-codename"
          :aria-describedby="validationMessage ? 'xiaomi-codename-error' : undefined"
          :aria-invalid="Boolean(validationMessage)"
          autocomplete="off"
          class="focus:border-brand-primary focus:ring-brand-primary/20 min-w-0 flex-1 rounded-2xl border border-black/15 bg-transparent px-4 py-3 transition outline-none focus:ring-4 dark:border-white/20"
          :disabled="loading"
          inputmode="text"
          maxlength="64"
          :placeholder="'例如 sea、sunstone、emerald'"
          spellcheck="false"
          type="text"
          :value="modelValue"
          @input="onInput"
        />
        <button
          class="bg-brand-primary rounded-2xl px-6 py-3 font-medium text-white transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60"
          :disabled="loading"
          type="submit"
        >
          {{ loading ? '查詢中…' : '查詢 Fastboot ROM' }}
        </button>
      </div>
      <p
        v-if="validationMessage"
        id="xiaomi-codename-error"
        class="text-sm text-red-700 dark:text-red-300"
        role="alert"
      >
        {{ validationMessage }}
      </p>
      <button
        class="text-brand-primary rounded-lg px-1 py-1 text-sm font-medium hover:underline disabled:cursor-not-allowed disabled:opacity-60"
        :disabled="loading"
        type="button"
        @click="emit('example')"
      >
        使用 sea 範例
      </button>
    </form>
  </section>
</template>
