<script setup lang="ts">
import type { FastbootVariableResult } from '../types'

defineProps<{
  variables: FastbootVariableResult[]
}>()

function displayNormalized(value: FastbootVariableResult['normalizedValue']): string {
  if (value === null) return '—'
  return String(value)
}

function statusLabel(status: FastbootVariableResult['status']): string {
  if (status === 'success') return '成功'
  if (status === 'unsupported') return '不支援'
  return '失敗'
}
</script>

<template>
  <div class="overflow-x-auto rounded-2xl border border-black/10 dark:border-white/10">
    <table class="w-full min-w-3xl border-collapse text-left text-sm">
      <thead class="bg-black/5 dark:bg-white/5">
        <tr>
          <th class="px-4 py-3 font-medium">變數</th>
          <th class="px-4 py-3 font-medium">原始值</th>
          <th class="px-4 py-3 font-medium">解析結果</th>
          <th class="px-4 py-3 font-medium">狀態</th>
          <th class="px-4 py-3 font-medium">耗時</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="variable in variables"
          :key="variable.name"
          class="border-t border-black/10 dark:border-white/10"
        >
          <td class="px-4 py-3 font-mono">{{ variable.name }}</td>
          <td class="max-w-xs px-4 py-3 font-mono break-all">{{ variable.rawValue ?? '—' }}</td>
          <td class="max-w-xs px-4 py-3 font-mono break-all">
            {{ displayNormalized(variable.normalizedValue) }}
          </td>
          <td class="px-4 py-3">
            {{ statusLabel(variable.status) }}
            <span
              v-if="variable.errorCode"
              class="block font-mono text-xs text-black/50 dark:text-white/50"
            >
              {{ variable.errorCode }}
            </span>
          </td>
          <td class="px-4 py-3 tabular-nums">{{ variable.durationMs }} ms</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
