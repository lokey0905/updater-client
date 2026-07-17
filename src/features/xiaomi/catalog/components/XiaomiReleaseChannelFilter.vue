<script setup lang="ts">
import type {
  XiaomiReleaseChannelFilterItem,
  XiaomiReleaseChannelFilterValue
} from '../services/romBrowserService'

defineProps<{
  modelValue: XiaomiReleaseChannelFilterValue
  options: XiaomiReleaseChannelFilterItem[]
}>()

const emit = defineEmits<{
  'update:modelValue': [value: XiaomiReleaseChannelFilterValue]
}>()
</script>

<template>
  <section aria-labelledby="xiaomi-release-channel-filter-heading">
    <h2
      id="xiaomi-release-channel-filter-heading"
      class="mb-3 text-sm font-medium text-black/60 dark:text-white/60"
    >
      版本類型
    </h2>
    <div class="flex flex-wrap gap-2">
      <button
        v-for="option in options"
        :key="option.value"
        class="rounded-xl px-4 py-2 text-sm font-medium transition"
        :class="
          modelValue === option.value
            ? 'bg-black text-white dark:bg-white dark:text-black'
            : 'bg-black/5 hover:bg-black/10 dark:bg-white/5 dark:hover:bg-white/10'
        "
        type="button"
        @click="emit('update:modelValue', option.value)"
      >
        {{ option.label }} · {{ option.count }}
      </button>
    </div>
  </section>
</template>
