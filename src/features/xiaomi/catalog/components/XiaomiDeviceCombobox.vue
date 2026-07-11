<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import type { XiaomiDeviceIndexEntry, XiaomiDeviceSearchResult } from '../../devices/types'

const props = defineProps<{
  modelValue: string
  suggestions: XiaomiDeviceSearchResult[]
  loading: boolean
  errorMessage?: string | null
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
  query: [value: string]
  select: [entry: XiaomiDeviceIndexEntry]
  submit: [value: string]
}>()

const hasFocus = ref(false)
const dismissed = ref(false)
const activeIndex = ref(0)
const listboxId = 'xiaomi-device-suggestions'
const expanded = computed(() => hasFocus.value && !dismissed.value && props.suggestions.length > 0)
const activeDescendant = computed(() =>
  expanded.value ? `${listboxId}-${activeIndex.value}` : undefined
)

watch(
  () => props.suggestions,
  () => {
    activeIndex.value = 0
    dismissed.value = false
  }
)

function onInput(event: Event): void {
  const value = (event.target as HTMLInputElement).value
  dismissed.value = false
  emit('update:modelValue', value)
  emit('query', value)
}

function select(entry: XiaomiDeviceIndexEntry): void {
  dismissed.value = true
  emit('select', entry)
}

function submit(): void {
  if (expanded.value && props.suggestions[activeIndex.value]) {
    select(props.suggestions[activeIndex.value].entry)
    return
  }
  emit('submit', props.modelValue)
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    dismissed.value = false
    activeIndex.value = Math.min(activeIndex.value + 1, props.suggestions.length - 1)
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    dismissed.value = false
    activeIndex.value = Math.max(activeIndex.value - 1, 0)
  } else if (event.key === 'Escape') {
    event.preventDefault()
    dismissed.value = true
  }
}

function onBlur(): void {
  window.setTimeout(() => {
    hasFocus.value = false
  }, 120)
}
</script>

<template>
  <section
    class="rounded-3xl border border-black/10 bg-white p-6 shadow-sm sm:p-8 dark:border-white/10 dark:bg-white/5"
  >
    <p class="text-brand-primary mb-2 text-sm font-medium tracking-wide">WEB FLASHER</p>
    <h1 class="text-3xl font-medium tracking-tight sm:text-4xl">Xiaomi Fastboot ROM</h1>
    <p class="mt-3 max-w-2xl text-black/60 dark:text-white/60">
      搜尋機型名稱或輸入裝置 codename，瀏覽完整 Fastboot ROM 歷史版本。
    </p>

    <form class="mt-6" novalidate @submit.prevent="submit">
      <label class="mb-2 block text-sm font-medium" for="xiaomi-device-search">
        搜尋機型或 codename
      </label>
      <div class="flex flex-col gap-3 sm:flex-row">
        <div class="relative min-w-0 flex-1">
          <input
            id="xiaomi-device-search"
            :aria-activedescendant="activeDescendant"
            aria-autocomplete="list"
            :aria-controls="listboxId"
            :aria-expanded="expanded"
            autocomplete="off"
            class="focus:border-brand-primary focus:ring-brand-primary/20 w-full rounded-2xl border border-black/15 bg-transparent px-4 py-3 transition outline-none focus:ring-4 dark:border-white/20"
            :disabled="loading"
            placeholder="例如 Redmi Note 12S、POCO M6 Pro、sea"
            role="combobox"
            spellcheck="false"
            type="text"
            :value="modelValue"
            @blur="onBlur"
            @focus="hasFocus = true"
            @input="onInput"
            @keydown="onKeydown"
          />

          <ul
            v-if="expanded"
            :id="listboxId"
            class="absolute z-20 mt-2 max-h-80 w-full overflow-y-auto rounded-2xl border border-black/10 bg-white p-2 shadow-xl dark:border-white/10 dark:bg-[#202124]"
            role="listbox"
          >
            <li
              v-for="(suggestion, index) in suggestions"
              :id="`${listboxId}-${index}`"
              :key="suggestion.entry.codename"
              :aria-selected="index === activeIndex"
              class="cursor-pointer rounded-xl px-3 py-2.5"
              :class="
                index === activeIndex
                  ? 'bg-brand-light dark:bg-brand-dark'
                  : 'hover:bg-black/5 dark:hover:bg-white/5'
              "
              role="option"
              @mousedown.prevent="select(suggestion.entry)"
              @mousemove="activeIndex = index"
            >
              <div class="font-medium">{{ suggestion.entry.displayName }}</div>
              <div class="mt-0.5 font-mono text-xs text-black/50 dark:text-white/50">
                {{ suggestion.entry.codename }}
              </div>
            </li>
          </ul>
        </div>

        <button
          class="bg-brand-primary rounded-2xl px-6 py-3 font-medium text-white transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60"
          :disabled="loading"
          type="submit"
        >
          {{ loading ? '查詢中…' : '查看 ROM' }}
        </button>
      </div>

      <p v-if="errorMessage" class="mt-3 text-sm text-red-700 dark:text-red-300" role="alert">
        {{ errorMessage }}
      </p>
      <p class="mt-3 text-xs text-black/50 dark:text-white/50">
        索引沒有列出的合法 codename 仍可直接查詢 Archive。
      </p>
    </form>
  </section>
</template>
