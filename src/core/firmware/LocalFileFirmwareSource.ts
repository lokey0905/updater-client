import type { FirmwareSource } from './FirmwareSource'

export interface LocalFileFirmwareSource extends FirmwareSource {
  readonly kind: 'local-file'
  readonly file: File
}
