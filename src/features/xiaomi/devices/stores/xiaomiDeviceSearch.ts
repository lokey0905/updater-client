import { defineStore } from 'pinia'
import { ref } from 'vue'

import { isAbortError } from '../../catalog/errors'
import type { DeviceIndexProvider } from '../providers/DeviceIndexProvider'
import { DeviceIndexError, XfuDeviceIndexProvider } from '../providers/XfuDeviceIndexProvider'
import { searchXiaomiDevices } from '../services/deviceSearchService'
import type { XiaomiDeviceIndexEntry, XiaomiDeviceSearchResult } from '../types'

export type XiaomiDeviceSearchStatus = 'idle' | 'loading' | 'ready' | 'error'

export function createXiaomiDeviceSearchStore(
  provider: DeviceIndexProvider,
  storeId = 'xiaomi-device-search'
) {
  return defineStore(storeId, () => {
    const query = ref('')
    const status = ref<XiaomiDeviceSearchStatus>('idle')
    const entries = ref<XiaomiDeviceIndexEntry[]>([])
    const suggestions = ref<XiaomiDeviceSearchResult[]>([])
    const errorMessage = ref<string | null>(null)
    let activeController: AbortController | null = null

    async function ensureIndex(forceRefresh = false): Promise<void> {
      if (entries.value.length > 0 && !forceRefresh) return

      activeController?.abort()
      const controller = new AbortController()
      activeController = controller
      status.value = 'loading'
      errorMessage.value = null

      try {
        const result = await provider.getDevices({
          signal: controller.signal,
          forceRefresh
        })
        if (activeController !== controller) return
        entries.value = result.entries
        suggestions.value = searchXiaomiDevices(entries.value, query.value)
        status.value = 'ready'
      } catch (error: unknown) {
        if (activeController !== controller || isAbortError(error)) return
        status.value = 'error'
        errorMessage.value =
          error instanceof DeviceIndexError
            ? error.message
            : '無法讀取 Xiaomi 機型索引，請稍後再試。'
      } finally {
        if (activeController === controller) activeController = null
      }
    }

    async function search(value: string): Promise<void> {
      query.value = value
      if (entries.value.length === 0) await ensureIndex()
      suggestions.value = searchXiaomiDevices(entries.value, value)
    }

    function clearSuggestions(): void {
      suggestions.value = []
    }

    function cancel(): void {
      activeController?.abort()
      activeController = null
    }

    return {
      query,
      status,
      entries,
      suggestions,
      errorMessage,
      ensureIndex,
      search,
      clearSuggestions,
      cancel
    }
  })
}

const deviceIndexProvider = new XfuDeviceIndexProvider()

export const useXiaomiDeviceSearchStore = createXiaomiDeviceSearchStore(deviceIndexProvider)
