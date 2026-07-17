import { describe, expect, it } from 'vitest'

import type { RomIntegrityEvidence } from '../RomIntegrity'
import {
  RomIntegrityEvidenceService,
  RomIntegrityFileTokenRegistry
} from '../RomIntegrityEvidenceService'

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

const base: RomIntegrityEvidence = {
  status: 'trusted-match',
  calculatedMd5: 'a'.repeat(32),
  calculatedSha256: 'b'.repeat(64),
  checksumReferenceSource: 'XiaomiFirmwareUpdater',
  fileSizeBytes: 3,
  sizeCheckPassed: true
}

describe('RomIntegrityEvidenceService', () => {
  it('reuses evidence only for the same File reference and token', async () => {
    const service = new RomIntegrityEvidenceService(new RomIntegrityFileTokenRegistry())
    const file = new File([Uint8Array.from([1, 2, 3])], 'opal.tgz', { lastModified: 123 })
    const fingerprint = await sha256(Uint8Array.from([1, 2, 3]))
    const evidence = service.create(file, base, {
      archiveInspectionHash: 'c'.repeat(64),
      scriptHashes: { batch: 'd'.repeat(64) },
      firstMegabyteSha256: fingerprint,
      lastMegabyteSha256: fingerprint
    })

    await expect(service.validate(file, evidence)).resolves.toEqual({
      valid: true,
      fullRevalidationRequired: false
    })
    const replacement = new File([Uint8Array.from([1, 2, 3])], 'opal.tgz', {
      lastModified: 123
    })
    await expect(service.validate(replacement, evidence)).resolves.toMatchObject({
      valid: false,
      reason: 'evidence-invalidated'
    })
  })

  it('requires full revalidation when a quick fingerprint changes', async () => {
    const service = new RomIntegrityEvidenceService()
    const file = new File(['changed'], 'opal.tgz', { lastModified: 123 })
    const evidence = service.create(file, base, {
      archiveInspectionHash: 'c'.repeat(64),
      scriptHashes: {},
      firstMegabyteSha256: '0'.repeat(64),
      lastMegabyteSha256: '0'.repeat(64)
    })

    await expect(service.validate(file, evidence)).resolves.toMatchObject({
      valid: false,
      fullRevalidationRequired: true,
      reason: 'fingerprint-mismatch'
    })
  })

  it('strict policy always requests a complete hash and inspection', async () => {
    const service = new RomIntegrityEvidenceService()
    const file = new File(['x'], 'opal.tgz')
    const evidence = service.create(file, base, {
      archiveInspectionHash: 'c'.repeat(64),
      scriptHashes: {},
      firstMegabyteSha256: '0'.repeat(64),
      lastMegabyteSha256: '0'.repeat(64)
    })

    await expect(service.validate(file, evidence, { strict: true })).resolves.toMatchObject({
      valid: false,
      reason: 'strict-integrity-policy'
    })
  })

  it('never lets evidence override a known checksum mismatch', async () => {
    const service = new RomIntegrityEvidenceService()
    const file = new File(['x'], 'opal.tgz')
    const fingerprint = await sha256(new TextEncoder().encode('x'))
    const evidence = service.create(
      file,
      { ...base, status: 'trusted-mismatch' },
      {
        archiveInspectionHash: 'c'.repeat(64),
        scriptHashes: {},
        firstMegabyteSha256: fingerprint,
        lastMegabyteSha256: fingerprint
      }
    )

    await expect(service.validate(file, evidence)).resolves.toMatchObject({
      valid: false,
      reason: 'known-checksum-mismatch'
    })
  })

  it('contains no serial or local path fields', async () => {
    const service = new RomIntegrityEvidenceService()
    const file = new File(['x'], 'opal.tgz')
    const fingerprint = await sha256(new TextEncoder().encode('x'))
    const evidence = service.create(file, base, {
      archiveInspectionHash: 'c'.repeat(64),
      scriptHashes: {},
      firstMegabyteSha256: fingerprint,
      lastMegabyteSha256: fingerprint
    })
    const exported = JSON.stringify(evidence)

    expect(exported).not.toContain('serial')
    expect(exported).not.toContain('C:\\')
    expect(exported).not.toContain('filePath')
  })
})
