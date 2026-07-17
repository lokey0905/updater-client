import { describe, expect, it, vi } from 'vitest'

import type { FileHashService } from '@/core/download/FileHashService'

import { XiaomiLocalTgzVerifier } from '../services/XiaomiLocalTgzVerifier'

function hashService(md5: string, sha256: string | null) {
  const calculate = vi
    .fn()
    .mockImplementation((_file: File, options: Parameters<FileHashService['calculate']>[1]) =>
      Promise.resolve({
        md5,
        sha256: options.calculateSha256 ? sha256 : null
      })
    )
  return { service: { calculate } satisfies FileHashService, calculate }
}

describe('XiaomiLocalTgzVerifier', () => {
  it('uses official MD5 as the trusted reference without requiring a redundant SHA-256 pass', async () => {
    const md5 = 'a'.repeat(32)
    const hashes = hashService(md5, 'b'.repeat(64))
    const result = await new XiaomiLocalTgzVerifier(hashes.service).verify(
      new File(['x'], 'sea.tgz'),
      md5,
      '1 B',
      'XiaomiFirmwareUpdater'
    )

    expect(result).toEqual({
      status: 'trusted-match',
      calculatedMd5: md5,
      calculatedSha256: null,
      checksumReferenceSource: 'XiaomiFirmwareUpdater',
      fileSizeBytes: 1,
      sizeCheckPassed: true
    })
    expect(hashes.calculate).toHaveBeenCalledWith(
      expect.any(File),
      expect.objectContaining({ calculateSha256: false })
    )
  })

  it('calculates both local fingerprints when the trusted reference is unavailable', async () => {
    const hashes = hashService('b'.repeat(32), 'c'.repeat(64))
    const verifier = new XiaomiLocalTgzVerifier(hashes.service)

    await expect(
      verifier.verify(new File(['x'], 'sea.tgz'), null, '1 B', 'XiaomiFirmwareUpdater')
    ).resolves.toMatchObject({
      status: 'reference-unavailable',
      calculatedSha256: 'c'.repeat(64)
    })
    expect(hashes.calculate).toHaveBeenCalledWith(
      expect.any(File),
      expect.objectContaining({ calculateSha256: true })
    )
  })

  it('distinguishes a trusted mismatch from a missing reference', async () => {
    await expect(
      new XiaomiLocalTgzVerifier(hashService('b'.repeat(32), null).service).verify(
        new File(['x'], 'sea.tgz'),
        'a'.repeat(32),
        '1 B',
        'XiaomiFirmwareUpdater'
      )
    ).resolves.toMatchObject({ status: 'trusted-mismatch' })
  })
})
