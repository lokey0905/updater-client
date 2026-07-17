import type {
  FastbootLiteralCommand,
  FastbootLockCommand,
  FastbootTransport,
  FlashProgress
} from '@/core/transports/FastbootTransport'
import type { DeviceIdentity } from '@/core/transports/FlashTransport'

export class MockFastbootTransport implements FastbootTransport {
  readonly protocol = 'fastboot' as const
  readonly calls: string[] = []
  readonly variableReads: string[] = []
  readonly variables = new Map<string, string | null>([
    ['product', 'sea'],
    ['unlocked', 'yes'],
    ['secure', 'yes'],
    ['current-slot', 'a'],
    ['slot-count', '2'],
    ['anti', '1'],
    ['crc', null],
    ['is-userspace', 'no'],
    ['max-download-size', '0x10000000']
  ])
  connected = false
  failOn: string | null = null

  connect(): Promise<void> {
    this.connected = true
    this.calls.push('connect')
    return Promise.resolve()
  }

  disconnect(): Promise<void> {
    this.connected = false
    this.calls.push('disconnect')
    return Promise.resolve()
  }

  isConnected(): boolean {
    return this.connected
  }

  identify(): Promise<DeviceIdentity> {
    const product = this.variables.get('product')
    return Promise.resolve({ protocol: 'fastboot', ...(product ? { product } : {}) })
  }

  getVariable(name: string): Promise<string | null> {
    this.variableReads.push(name)
    return Promise.resolve(this.variables.get(name) ?? null)
  }

  async flash(
    partition: string,
    _file: File,
    onProgress?: (progress: FlashProgress) => void
  ): Promise<void> {
    await this.record(`flash:${partition}`)
    onProgress?.({ phase: 'flashing', fraction: 1, percent: 100 })
  }

  async flashPartition(
    partition: string,
    _image: Blob,
    onProgress?: (progress: FlashProgress) => void
  ): Promise<void> {
    await this.record(`flash:${partition}`)
    onProgress?.({ phase: 'flashing', fraction: 1, percent: 100 })
  }

  erase(partition: string): Promise<void> {
    return this.record(`erase:${partition}`)
  }

  erasePartition(partition: string): Promise<void> {
    return this.record(`erase:${partition}`)
  }

  format(partition: string): Promise<void> {
    return this.record(`format:${partition}`)
  }

  formatPartition(partition: string): Promise<void> {
    return this.record(`format:${partition}`)
  }

  wipe(): Promise<void> {
    return this.record('wipe')
  }

  wipeDevice(): Promise<void> {
    return this.record('wipe')
  }

  setActive(slot: string): Promise<void> {
    return this.record(`set-active:${slot}`)
  }

  setActiveSlot(slot: 'a' | 'b'): Promise<void> {
    return this.record(`set-active:${slot}`)
  }

  reboot(target?: 'bootloader' | 'fastboot'): Promise<void> {
    return this.record(`reboot:${target ?? 'system'}`)
  }

  lockBootloader(command: FastbootLockCommand): Promise<void> {
    return this.record(`lock:${command}`)
  }

  executeCommand(operation: FastbootLiteralCommand): Promise<void> {
    const namespace = operation.namespace === 'generic' ? '' : `${operation.namespace} `
    return this.record(
      `${namespace}${operation.command}${operation.args.length ? ` ${operation.args.join(' ')}` : ''}`
    )
  }

  runLiteralCommand(operation: FastbootLiteralCommand): Promise<void> {
    return this.executeCommand(operation)
  }

  private record(value: string): Promise<void> {
    this.calls.push(value)
    if (this.failOn === value) return Promise.reject(new Error(`mock failure: ${value}`))
    return Promise.resolve()
  }
}
