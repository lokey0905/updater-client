export type DownloadErrorCode =
  | 'unsupported'
  | 'cancelled'
  | 'cors'
  | 'network'
  | 'http'
  | 'missing-stream'
  | 'write'
  | 'checksum'
  | 'unsafe-source'

export class DownloadError extends Error {
  readonly code: DownloadErrorCode

  constructor(code: DownloadErrorCode, message: string) {
    super(message)
    this.name = 'DownloadError'
    this.code = code
  }
}
