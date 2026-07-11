import type { FlashTransport } from './FlashTransport'

/** Contract only. The future adapter will dynamically import libamlburn. */
export interface AmlogicTransport extends FlashTransport {
  readonly protocol: 'amlogic'
}
