import { getRomIntegrityStatus, type RomIntegrityStatus } from './RomIntegrity'
import { BrowserFileHashService } from './BrowserFileHashService'
import type { FileHashService } from './FileHashService'

export interface FileMd5VerificationProgress {
  bytesRead: number
  totalBytes: number
  percent: number
}

export interface FileMd5VerificationResult {
  integrityStatus: RomIntegrityStatus
  calculatedMd5: string
  calculatedSha256: string | null
}

export interface FileMd5Verifier {
  verify(
    file: File,
    expectedMd5: string | null,
    options?: {
      signal?: AbortSignal
      onProgress?: (progress: FileMd5VerificationProgress) => void
    }
  ): Promise<FileMd5VerificationResult>
}

export class BrowserFileMd5Verifier implements FileMd5Verifier {
  private readonly hashService: FileHashService

  constructor(hashService: FileHashService = new BrowserFileHashService()) {
    this.hashService = hashService
  }

  async verify(
    file: File,
    expectedMd5: string | null,
    options: {
      signal?: AbortSignal
      onProgress?: (progress: FileMd5VerificationProgress) => void
    } = {}
  ): Promise<FileMd5VerificationResult> {
    const hashes = await this.hashService.calculate(file, {
      calculateSha256: expectedMd5 === null,
      signal: options.signal,
      onProgress: options.onProgress
    })
    return {
      integrityStatus: getRomIntegrityStatus(expectedMd5, hashes.md5),
      calculatedMd5: hashes.md5,
      calculatedSha256: hashes.sha256
    }
  }
}
