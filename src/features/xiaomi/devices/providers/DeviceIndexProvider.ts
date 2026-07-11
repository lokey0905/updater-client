import type { XiaomiDeviceIndexResult } from '../types'

export interface DeviceIndexProvider {
  getDevices(options?: {
    signal?: AbortSignal
    forceRefresh?: boolean
  }): Promise<XiaomiDeviceIndexResult>
}
