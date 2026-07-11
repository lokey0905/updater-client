import type { FlashTransport } from './FlashTransport'

/** Contract only. The future adapter will dynamically import the Yume ADB packages. */
export interface AdbTransport extends FlashTransport {
  readonly protocol: 'adb'
}
