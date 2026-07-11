import type { FlashTransport } from './FlashTransport'

/** Contract only. The future adapter will dynamically import libmjolnir. */
export interface OdinTransport extends FlashTransport {
  readonly protocol: 'odin'
}
