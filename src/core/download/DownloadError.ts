export type DownloadErrorCode =
  | 'unsupported'
  | 'workspace-required'
  | 'cancelled'
  | 'cors'
  | 'network'
  | 'http'
  | 'missing-stream'
  | 'resume-unsupported'
  | 'write'
  | 'checksum'
  | 'unsafe-source'

export class DownloadError extends Error {
  readonly code: DownloadErrorCode
  readonly integrityEvidence: RomIntegrityEvidence | null

  constructor(
    code: DownloadErrorCode,
    message: string,
    integrityEvidence: RomIntegrityEvidence | null = null
  ) {
    super(message)
    this.name = 'DownloadError'
    this.code = code
    this.integrityEvidence = integrityEvidence
  }
}
import type { RomIntegrityEvidence } from './RomIntegrity'
