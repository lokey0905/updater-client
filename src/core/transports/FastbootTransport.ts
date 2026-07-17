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

export type FastbootRebootTarget = 'bootloader' | 'fastboot'
export type FastbootTransferProgressHandler = (progress: FlashProgress) => void

export interface PhysicalFastbootTransport extends FlashTransport {
  readonly protocol: 'fastboot'

  getVariable(name: string): Promise<string | null>
  flashPartition(
    partition: string,
    image: Blob,
    onProgress?: FastbootTransferProgressHandler
  ): Promise<void>
  erasePartition(partition: string): Promise<void>
  formatPartition(partition: string): Promise<void>
  wipeDevice(): Promise<void>
  setActiveSlot(slot: 'a' | 'b'): Promise<void>
  reboot(target?: FastbootRebootTarget): Promise<void>
  runLiteralCommand(command: FastbootLiteralCommand): Promise<void>
}

export interface FastbootTransport extends PhysicalFastbootTransport {
  flash(
    partition: string,
    file: File,
    onProgress?: (progress: FlashProgress) => void
  ): Promise<void>
  erase(partition: string): Promise<void>
  format(partition: string): Promise<void>
  wipe(): Promise<void>
  setActive(slot: string): Promise<void>
  lockBootloader(command: FastbootLockCommand): Promise<void>
  executeCommand(command: FastbootLiteralCommand): Promise<void>
}
