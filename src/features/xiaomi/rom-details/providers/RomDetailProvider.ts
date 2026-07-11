import type { XiaomiFastbootRom } from '../../catalog/types'
import type { XiaomiFastbootRomDetails } from '../types'

export interface RomDetailProvider {
  getFastbootRomDetails(
    rom: XiaomiFastbootRom,
    options?: {
      signal?: AbortSignal
      forceRefresh?: boolean
    }
  ): Promise<XiaomiFastbootRomDetails>
}
