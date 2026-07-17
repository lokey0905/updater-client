import type { FastbootLockCommand, FastbootTransport, FlashProgress } from '../FastbootTransport'
import type { DeviceIdentity } from '../FlashTransport'
import { FastbootTransportError, toFastbootTransportError } from './FastbootTransportError'

interface FastbootCommandResponse {
  text: string
  dataSize?: string
}

interface UsbDeviceHandle {
  readonly opened: boolean
  close(): Promise<void>
}

interface FastbootClient {
  readonly isConnected: boolean
  readonly device: UsbDeviceHandle | null
  connect(): Promise<void>
  waitForDisconnect(): Promise<unknown>
  getVariable(name: string): Promise<string | null>
  runCommand(command: string): Promise<FastbootCommandResponse>
  flashBlob(
    partition: string,
    slot: string | undefined,
    blob: Blob,
    onProgress?: (progress: number) => void
  ): Promise<void>
  reboot(target?: string, wait?: boolean, onReconnect?: () => void): Promise<void>
}

interface FastbootModule {
  FastbootDevice: new () => FastbootClient
}

export type FastbootModuleLoader = () => Promise<FastbootModule>

const loadFastbootModule: FastbootModuleLoader = () => import('@lineageos-infra/android-fastboot')

const SAFE_ARGUMENT_PATTERN = /^[a-z0-9_.-]+$/i

function validateArgument(value: string, label: string): string {
  const normalized = value.trim()
  if (!normalized || !SAFE_ARGUMENT_PATTERN.test(normalized)) {
    throw new FastbootTransportError('invalid-argument', `${label} 格式不正確。`)
  }
  return normalized
}

export class WebUsbFastbootTransport implements FastbootTransport {
  readonly protocol = 'fastboot' as const

  private client: FastbootClient | null = null
  private readonly moduleLoader: FastbootModuleLoader

  constructor(moduleLoader: FastbootModuleLoader = loadFastbootModule) {
    this.moduleLoader = moduleLoader
  }

  async connect(): Promise<void> {
    if (!('usb' in navigator)) {
      throw new FastbootTransportError('unsupported', '此瀏覽器不支援 WebUSB。')
    }

    try {
      if (!this.client) {
        const { FastbootDevice } = await this.moduleLoader()
        this.client = new FastbootDevice()
      }
      await this.client.connect()
    } catch (error: unknown) {
      this.client = null
      throw toFastbootTransportError(error)
    }
  }

  async disconnect(): Promise<void> {
    const usbDevice = this.client?.device
    this.client = null
    if (usbDevice?.opened) await usbDevice.close().catch(() => undefined)
  }

  isConnected(): boolean {
    return this.client?.isConnected ?? false
  }

  async identify(): Promise<DeviceIdentity> {
    const product = await this.getVariable('product')
    const model = await this.readOptionalVariable('model')
    return {
      protocol: 'fastboot',
      ...(product ? { product } : {}),
      ...(model ? { model } : {})
    }
  }

  async getVariable(name: string): Promise<string | null> {
    const variable = validateArgument(name, 'Fastboot 變數名稱')
    try {
      return await this.requireClient().getVariable(variable)
    } catch (error: unknown) {
      throw toFastbootTransportError(error)
    }
  }

  async flash(
    partition: string,
    file: File,
    onProgress?: (progress: FlashProgress) => void
  ): Promise<void> {
    const target = validateArgument(partition, '分區名稱')
    try {
      onProgress?.({ phase: 'preparing', fraction: 0, percent: 0 })
      await this.requireClient().flashBlob(target, 'current', file, (fraction) => {
        const normalized = Math.min(1, Math.max(0, fraction))
        onProgress?.({
          phase: normalized >= 1 ? 'flashing' : 'transferring',
          fraction: normalized,
          percent: normalized * 100
        })
      })
    } catch (error: unknown) {
      throw toFastbootTransportError(error)
    }
  }

  async erase(partition: string): Promise<void> {
    await this.runRestrictedCommand(`erase:${validateArgument(partition, '分區名稱')}`)
  }

  format(partition: string): Promise<void> {
    void partition
    return Promise.reject(
      new FastbootTransportError('unsupported', 'format 語義尚未完成實體裝置驗證，目前只允許預覽。')
    )
  }

  wipe(): Promise<void> {
    return Promise.reject(
      new FastbootTransportError(
        'unsupported',
        'fastboot -w 語義尚未完成實體裝置驗證，目前只允許預覽。'
      )
    )
  }

  async setActive(slot: string): Promise<void> {
    const normalized = slot.trim().toLowerCase()
    if (normalized !== 'a' && normalized !== 'b') {
      throw new FastbootTransportError('invalid-argument', '作用中 slot 只能是 a 或 b。')
    }
    await this.runRestrictedCommand(`set_active:${normalized}`)
  }

  async reboot(target?: 'bootloader' | 'fastboot'): Promise<void> {
    try {
      await this.requireClient().reboot(target)
    } catch (error: unknown) {
      throw toFastbootTransportError(error)
    }
  }

  lockBootloader(command: FastbootLockCommand): Promise<void> {
    return this.runRestrictedCommand(command)
  }

  executeOemCdms(): Promise<void> {
    return this.runRestrictedCommand('oem cdms')
  }

  async waitForDisconnect(): Promise<void> {
    try {
      await this.requireClient().waitForDisconnect()
    } catch (error: unknown) {
      throw toFastbootTransportError(error)
    }
  }

  private requireClient(): FastbootClient {
    if (!this.client?.isConnected) {
      throw new FastbootTransportError('not-connected', '尚未連接 Fastboot 裝置。')
    }
    return this.client
  }

  private async readOptionalVariable(name: string): Promise<string | null> {
    try {
      return await this.getVariable(name)
    } catch {
      return null
    }
  }

  private async runRestrictedCommand(command: string): Promise<void> {
    try {
      await this.requireClient().runCommand(command)
    } catch (error: unknown) {
      throw toFastbootTransportError(error)
    }
  }
}
