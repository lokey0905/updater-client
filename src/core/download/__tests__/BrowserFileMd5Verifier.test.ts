import { describe, expect, it, vi } from 'vitest'

import type { FileHashService } from '../FileHashService'
import { BrowserFileMd5Verifier } from '../BrowserFileMd5Verifier'

function hashService(md5: string, sha256: string | null) {
  const calculate = vi
    .fn()
    .mockImplementation((file: File, options: Parameters<FileHashService['calculate']>[1]) => {
      options.onProgress?.({ bytesRead: file.size, totalBytes: file.size, percent: 100 })
      return Promise.resolve({ md5, sha256: options.calculateSha256 ? sha256 : null })
    })
  return { service: { calculate } satisfies FileHashService, calculate }
}

describe('BrowserFileMd5Verifier', () => {
  it('uses background hashing and only calculates MD5 when a trusted reference exists', async () => {
    const md5 = 'a'.repeat(32)
    const hashes = hashService(md5, 'b'.repeat(64))
    const file = new File([Uint8Array.from([1, 2, 3])], 'rom.tgz')
    const progress = vi.fn()

    await expect(
      new BrowserFileMd5Verifier(hashes.service).verify(file, md5, { onProgress: progress })
    ).resolves.toEqual({
      integrityStatus: 'trusted-match',
      calculatedMd5: md5,
      calculatedSha256: null
    })
    expect(hashes.calculate).toHaveBeenCalledWith(
      file,
      expect.objectContaining({ calculateSha256: false })
    )
    expect(progress).toHaveBeenLastCalledWith({ bytesRead: 3, totalBytes: 3, percent: 100 })
  })

  it('calculates MD5 and SHA-256 when no trusted checksum reference exists', async () => {
    const md5 = 'b'.repeat(32)
    const sha256 = 'c'.repeat(64)
    const hashes = hashService(md5, sha256)

    await expect(
      new BrowserFileMd5Verifier(hashes.service).verify(new File(['x'], 'rom.tgz'), null)
    ).resolves.toEqual({
      integrityStatus: 'reference-unavailable',
      calculatedMd5: md5,
      calculatedSha256: sha256
    })
    expect(hashes.calculate).toHaveBeenCalledWith(
      expect.any(File),
      expect.objectContaining({ calculateSha256: true })
    )
  })

  it('keeps a trusted mismatch as a non-overridable integrity result', async () => {
    await expect(
      new BrowserFileMd5Verifier(hashService('b'.repeat(32), null).service).verify(
        new File(['x'], 'rom.tgz'),
        'a'.repeat(32)
      )
    ).resolves.toMatchObject({ integrityStatus: 'trusted-mismatch' })
  })
})
