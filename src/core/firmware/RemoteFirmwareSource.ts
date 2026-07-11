import type { FirmwareSource } from './FirmwareSource'

export interface RemoteFirmwareSource extends FirmwareSource {
  readonly kind: 'remote'
  readonly url: URL
}
