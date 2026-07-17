import type { FlashTransport } from './FlashTransport'

export type AdbLiteralOperation =
  | { type: 'reboot'; target?: 'system' | 'bootloader' | 'fastboot' }
  | { type: 'push'; remotePath: string }
  | { type: 'sideload' }
  | { type: 'install'; args: readonly string[] }
  | { type: 'shell'; command: string; args: readonly string[] }

/** Contract only. The future adapter will dynamically import the Yume ADB packages. */
export interface AdbTransport extends FlashTransport {
  readonly protocol: 'adb'

  execute(operation: AdbLiteralOperation, file?: File): Promise<void>
}
