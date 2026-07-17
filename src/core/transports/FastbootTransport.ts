import type { FlashTransport } from './FlashTransport'

export type FastbootProgressPhase = 'preparing' | 'transferring' | 'flashing'

export interface FlashProgress {
  phase: FastbootProgressPhase
  fraction: number
  percent: number
}

export type FastbootLockCommand = 'flashing lock' | 'oem lock'

export interface FastbootLiteralCommand {
  namespace: 'oem' | 'flashing' | 'generic'
  command: string
  args: readonly string[]
}

export interface FastbootTransport extends FlashTransport {
  readonly protocol: 'fastboot'

  getVariable(name: string): Promise<string | null>
  flash(
    partition: string,
    file: File,
    onProgress?: (progress: FlashProgress) => void
  ): Promise<void>
  erase(partition: string): Promise<void>
  format(partition: string): Promise<void>
  wipe(): Promise<void>
  setActive(slot: string): Promise<void>
  reboot(target?: 'bootloader' | 'fastboot'): Promise<void>
  lockBootloader(command: FastbootLockCommand): Promise<void>
  executeCommand(command: FastbootLiteralCommand): Promise<void>
}
