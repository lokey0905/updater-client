import { defineStore } from 'pinia'
import { ref } from 'vue'

import { isAbortError } from '../../catalog/errors'
import type { XiaomiFastbootRom } from '../../catalog/types'
import { RomDetailParseError } from '../parsers/xfuRomDetailParser'
import type { RomDetailProvider } from '../providers/RomDetailProvider'
import {
  RomDetailNetworkError,
  XfuGithubRomDetailProvider
} from '../providers/XfuGithubRomDetailProvider'
import type { XiaomiFastbootRomDetails } from '../types'

export type XiaomiRomDetailsStatus = 'idle' | 'loading' | 'success' | 'error'

export function createXiaomiRomDetailsStore(
  provider: RomDetailProvider,
  storeId = 'xiaomi-rom-details'
) {
  return defineStore(storeId, () => {
    const status = ref<XiaomiRomDetailsStatus>('idle')
    const activeRomId = ref<string | null>(null)
    const details = ref<XiaomiFastbootRomDetails | null>(null)
    const errorMessage = ref<string | null>(null)
    let activeController: AbortController | null = null

    async function load(rom: XiaomiFastbootRom, forceRefresh = false): Promise<void> {
      activeController?.abort()
      const controller = new AbortController()
      activeController = controller
      activeRomId.value = rom.id
      details.value = null
      errorMessage.value = null
      status.value = 'loading'

      try {
        const result = await provider.getFastbootRomDetails(rom, {
          signal: controller.signal,
          forceRefresh
        })
        if (activeController !== controller) return
        details.value = result
        status.value = 'success'
      } catch (error: unknown) {
        if (activeController !== controller || isAbortError(error)) return
        status.value = 'error'
        errorMessage.value =
          error instanceof RomDetailParseError || error instanceof RomDetailNetworkError
            ? error.message
            : '無法讀取 ROM 詳細資料，請稍後再試。'
      } finally {
        if (activeController === controller) activeController = null
      }
    }

    function reset(): void {
      activeController?.abort()
      activeController = null
      status.value = 'idle'
      activeRomId.value = null
      details.value = null
      errorMessage.value = null
    }

    function cancel(): void {
      activeController?.abort()
      activeController = null
      if (status.value === 'loading') status.value = 'idle'
    }

    return {
      status,
      activeRomId,
      details,
      errorMessage,
      load,
      reset,
      cancel
    }
  })
}

const romDetailProvider = new XfuGithubRomDetailProvider()

export const useXiaomiRomDetailsStore = createXiaomiRomDetailsStore(romDetailProvider)
