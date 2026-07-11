import type { XiaomiRomCatalogResult } from '../types'

export interface RomCatalogProvider {
  getFastbootRoms(
    codename: string,
    options?: {
      signal?: AbortSignal
      forceRefresh?: boolean
    }
  ): Promise<XiaomiRomCatalogResult>
}
