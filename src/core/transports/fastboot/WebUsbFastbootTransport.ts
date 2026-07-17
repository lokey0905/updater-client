import type {
  FastbootLiteralCommand,
  FastbootLockCommand,
  FastbootTransport,
  FlashProgress
} from '../FastbootTransport'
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

const SAFE_ARGUMENT_PATTERN = /^[a-z0-9._:+-]+$/i
const FASTBOOT_PROTOCOL_COMMAND_BYTES = 64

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
    return this.flashPartition(partition, file, onProgress)
  }

  async flashPartition(
    partition: string,
    image: Blob,
    onProgress?: (progress: FlashProgress) => void
  ): Promise<void> {
    const target = validateArgument(partition, '分區名稱')
    try {
      onProgress?.({ phase: 'preparing', fraction: 0, percent: 0 })
      // Partition resolution is completed before execution, so the adapter must not append a slot.
      await this.requireClient().flashBlob(target, undefined, image, (fraction) => {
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
    return this.erasePartition(partition)
  }

  async erasePartition(partition: string): Promise<void> {
    await this.runRestrictedCommand(`erase:${validateArgument(partition, '分區名稱')}`)
  }

  format(partition: string): Promise<void> {
    return this.formatPartition(partition)
  }

  formatPartition(partition: string): Promise<void> {
    return this.runRestrictedCommand(`format:${validateArgument(partition, '分區名稱')}`)
  }

  wipe(): Promise<void> {
    return this.wipeDevice()
  }

  wipeDevice(): Promise<void> {
    return this.runRestrictedCommand('-w')
  }

  async setActive(slot: string): Promise<void> {
    const normalized = slot.trim().toLowerCase()
    if (normalized !== 'a' && normalized !== 'b') {
      throw new FastbootTransportError('invalid-argument', '作用中 slot 只能是 a 或 b。')
    }
    await this.setActiveSlot(normalized)
  }

  async setActiveSlot(slot: 'a' | 'b'): Promise<void> {
    await this.runRestrictedCommand(`set_active:${slot}`)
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

  async executeCommand(operation: FastbootLiteralCommand): Promise<void> {
    return this.runLiteralCommand(operation)
  }

  async runLiteralCommand(operation: FastbootLiteralCommand): Promise<void> {
    const namespace = operation.namespace
    const command = validateArgument(operation.command, 'Fastboot command')
    const args = operation.args.map((argument) => validateArgument(argument, 'Fastboot 參數'))
    if (namespace === 'generic' && command === 'getvar' && args.length === 1) {
      await this.getVariable(args[0] ?? '')
      return
    }
    const rawCommand = [namespace === 'generic' ? '' : namespace, command, ...args]
      .filter(Boolean)
      .join(' ')
    if (new TextEncoder().encode(rawCommand).byteLength > FASTBOOT_PROTOCOL_COMMAND_BYTES) {
      throw new FastbootTransportError('invalid-argument', 'Fastboot command 超過 protocol 長度。')
    }
    await this.runRestrictedCommand(rawCommand)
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
