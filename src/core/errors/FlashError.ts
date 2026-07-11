import type { FlashProtocol } from '../transports/FlashTransport'

export class FlashError extends Error {
  readonly code: string
  readonly protocol?: FlashProtocol
  readonly recoverable: boolean

  constructor(
    message: string,
    options: {
      code: string
      protocol?: FlashProtocol
      recoverable?: boolean
    }
  ) {
    super(message)
    this.name = 'FlashError'
    this.code = options.code
    this.protocol = options.protocol
    this.recoverable = options.recoverable ?? false
  }
}
