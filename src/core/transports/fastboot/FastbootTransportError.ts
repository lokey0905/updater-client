export type FastbootTransportErrorCode =
  | 'unsupported'
  | 'not-connected'
  | 'permission'
  | 'disconnected'
  | 'invalid-argument'
  | 'device'
  | 'cancelled'

export class FastbootTransportError extends Error {
  readonly code: FastbootTransportErrorCode
  readonly cause: unknown

  constructor(code: FastbootTransportErrorCode, message: string, cause?: unknown) {
    super(message)
    this.name = 'FastbootTransportError'
    this.code = code
    this.cause = cause
  }
}

export function toFastbootTransportError(error: unknown): FastbootTransportError {
  if (error instanceof FastbootTransportError) return error
  if (error instanceof DOMException && error.name === 'NotFoundError') {
    return new FastbootTransportError('cancelled', '已取消選擇 Fastboot 裝置。', error)
  }
  if (error instanceof DOMException && error.name === 'SecurityError') {
    return new FastbootTransportError('permission', '瀏覽器未允許存取 Fastboot USB 裝置。', error)
  }
  if (error instanceof Error && /disconnect|device unavailable/i.test(error.message)) {
    return new FastbootTransportError('disconnected', 'Fastboot 裝置已中斷連線。', error)
  }
  return new FastbootTransportError(
    'device',
    error instanceof Error ? error.message : 'Fastboot 操作失敗。',
    error
  )
}
