import { BrowserFileHashService } from '@/core/download/BrowserFileHashService'
import type { FileHashService } from '@/core/download/FileHashService'
import { getRomIntegrityStatus, type RomIntegrityEvidence } from '@/core/download/RomIntegrity'

import { checkXiaomiRomFileSize } from './XiaomiRomFileSizePolicy'

export interface XiaomiLocalTgzVerificationProgress {
  bytesRead: number
  totalBytes: number
  percent: number
}

export class XiaomiLocalTgzVerifier {
  private readonly hashService: FileHashService

  constructor(hashService: FileHashService = new BrowserFileHashService()) {
    this.hashService = hashService
  }

  async verify(
    file: File,
    expectedMd5: string | null,
    expectedSizeText: string | null,
    checksumReferenceSource: string | null,
    options: {
      signal?: AbortSignal
      onProgress?: (progress: XiaomiLocalTgzVerificationProgress) => void
    } = {}
  ): Promise<RomIntegrityEvidence> {
    const hashes = await this.hashService.calculate(file, {
      // A local SHA-256 is useful as an audit fingerprint only when no trusted checksum exists.
      calculateSha256: expectedMd5 === null,
      signal: options.signal,
      onProgress: options.onProgress
    })
    const sizeCheck = checkXiaomiRomFileSize(file.size, expectedSizeText)

    return {
      status: getRomIntegrityStatus(expectedMd5, hashes.md5),
      calculatedMd5: hashes.md5,
      calculatedSha256: hashes.sha256,
      checksumReferenceSource,
      fileSizeBytes: file.size,
      sizeCheckPassed: sizeCheck.passed
    }
  }
}
