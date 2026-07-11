import { defineStore } from 'pinia'
import { ref } from 'vue'

import { CatalogNetworkError, CatalogParseError, isAbortError } from '../errors'
import type { RomCatalogProvider } from '../providers/RomCatalogProvider'
import { XfuGithubArchiveProvider } from '../providers/XfuGithubArchiveProvider'
import type { XiaomiRomCatalogResult } from '../types'
import { InvalidXiaomiCodenameError, normalizeXiaomiCodename } from '../utils/codename'

export type XiaomiRomCatalogStatus = 'idle' | 'loading' | 'success' | 'partial' | 'empty' | 'error'

export interface XiaomiRomCatalogState {
  query: string
  normalizedCodename: string | null
  status: XiaomiRomCatalogStatus
  result: XiaomiRomCatalogResult | null
  errorMessage: string | null
  selectedRomId: string | null
}

function getUserFacingError(error: unknown): string {
  if (error instanceof InvalidXiaomiCodenameError) return error.message
  if (error instanceof CatalogParseError) return error.message
  if (error instanceof CatalogNetworkError) return error.message
  return '無法連線至 ROM 資料來源，請稍後再試。'
}

export function createXiaomiRomCatalogStore(
  provider: RomCatalogProvider,
  storeId = 'xiaomi-rom-catalog'
) {
  return defineStore(storeId, () => {
    const query = ref('')
    const normalizedCodename = ref<string | null>(null)
    const status = ref<XiaomiRomCatalogStatus>('idle')
    const result = ref<XiaomiRomCatalogResult | null>(null)
    const errorMessage = ref<string | null>(null)
    const selectedRomId = ref<string | null>(null)
    let activeController: AbortController | null = null

    async function runSearch(codename: string, forceRefresh = false): Promise<void> {
      activeController?.abort()
      query.value = codename
      normalizedCodename.value = null
      result.value = null
      errorMessage.value = null
      selectedRomId.value = null

      let normalized: string
      try {
        normalized = normalizeXiaomiCodename(codename)
      } catch (error: unknown) {
        status.value = 'error'
        errorMessage.value = getUserFacingError(error)
        return
      }

      normalizedCodename.value = normalized
      const controller = new AbortController()
      activeController = controller
      status.value = 'loading'

      try {
        const catalog = await provider.getFastbootRoms(normalized, {
          signal: controller.signal,
          forceRefresh
        })
        if (activeController !== controller) return

        result.value = catalog
        const hasFailedSource = Object.values(catalog.sources).some(
          (source) => source.status === 'failed'
        )
        status.value = hasFailedSource ? 'partial' : catalog.roms.length > 0 ? 'success' : 'empty'
      } catch (error: unknown) {
        if (activeController !== controller) return

        result.value = null
        if (isAbortError(error)) {
          status.value = 'idle'
          errorMessage.value = '查詢已取消。'
          return
        }

        if (import.meta.env.DEV) console.error(error)
        status.value = 'error'
        errorMessage.value = getUserFacingError(error)
      } finally {
        if (activeController === controller) activeController = null
      }
    }

    async function search(codename: string): Promise<void> {
      await runSearch(codename)
    }

    async function refresh(): Promise<void> {
      await runSearch(normalizedCodename.value ?? query.value, true)
    }

    function cancel(): void {
      if (!activeController) return
      activeController.abort()
      activeController = null
      status.value = 'idle'
      errorMessage.value = '查詢已取消。'
    }

    function selectRom(romId: string | null): void {
      selectedRomId.value =
        romId && result.value?.roms.some((rom) => rom.id === romId) ? romId : null
    }

    function reset(): void {
      activeController?.abort()
      activeController = null
      query.value = ''
      normalizedCodename.value = null
      status.value = 'idle'
      result.value = null
      errorMessage.value = null
      selectedRomId.value = null
    }

    return {
      query,
      normalizedCodename,
      status,
      result,
      errorMessage,
      selectedRomId,
      search,
      refresh,
      cancel,
      selectRom,
      reset
    }
  })
}

// The provider lives outside Pinia state so it never becomes a reactive object.
const xfuProvider = new XfuGithubArchiveProvider()

export const useXiaomiRomCatalogStore = createXiaomiRomCatalogStore(xfuProvider)
