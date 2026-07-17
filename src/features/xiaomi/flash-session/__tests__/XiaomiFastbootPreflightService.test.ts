import { describe, expect, it } from 'vitest'

import type { RomIntegrityEvidence } from '@/core/download/RomIntegrity'

import type { XiaomiFlashPlan } from '../../flash-plan/types'
import { XiaomiFastbootPreflightService } from '../services/XiaomiFastbootPreflightService'
import { MockFastbootTransport } from './mockFastbootTransport'

function plan(): XiaomiFlashPlan {
  return {
    mode: 'clean-all',
    policyMode: 'strict',
    canonicalScript: 'sea/flash_all.bat',
    sourceScript: 'sea/flash_all.bat',
    shellScript: null,
    operations: [
      { type: 'assert-product', allowedProducts: ['sea'] },
      { type: 'flash', partition: 'boot', archivePath: 'images/boot.img' }
    ],
    referencedFiles: ['images/boot.img'],
    missingFiles: [],
    issues: [],
    vendorCommandWarnings: [],
    unsupportedLines: [],
    ignoredLines: [],
    expectedProducts: ['sea'],
    shellDiff: {
      onlyInBatch: [],
      onlyInShell: [],
      reordered: [],
      conflicting: [],
      assertionDifferences: [],
      conditionalDifferences: [],
      warnings: [],
      hasDifferences: false,
      severity: 'none'
    },
    effects: {
      wipesUserdata: false,
      wipesMetadata: false,
      locksBootloader: false,
      changesSlot: false,
      requiresFastbootd: false,
      flashesCriticalPartitions: true,
      containsVendorCommands: false
    },
    executable: true,
    compatibilityCandidate: false
  }
}

function integrity(status: RomIntegrityEvidence['status'] = 'trusted-match'): RomIntegrityEvidence {
  return {
    status,
    calculatedMd5: status === 'not-calculated' ? null : 'a'.repeat(32),
    calculatedSha256: status === 'not-calculated' ? null : 'b'.repeat(64),
    checksumReferenceSource: 'XiaomiFirmwareUpdater',
    fileSizeBytes: 6_000_000_000,
    sizeCheckPassed: true
  }
}

function preflightOptions(status: RomIntegrityEvidence['status'] = 'trusted-match') {
  return {
    integrity: integrity(status),
    tgzSafetyPassed: true,
    sourceSafetyPassed: true,
    allowUnverifiedRomOverride: true,
    unverifiedRomOverrideAccepted: status === 'reference-unavailable'
  }
}

describe('XiaomiFastbootPreflightService', () => {
  it('passes only when product, unlock, MD5, plan, and extracted files are valid', async () => {
    const transport = new MockFastbootTransport()
    const result = await new XiaomiFastbootPreflightService().inspect(
      transport,
      plan(),
      new Map([['images/boot.img', new File([new Uint8Array([1])], 'boot.img')]]),
      preflightOptions()
    )

    expect(result.passed).toBe(true)
    expect(result.identity.variables['max-download-size']).toBe('0x10000000')
  })

  it('blocks a product mismatch', async () => {
    const transport = new MockFastbootTransport()
    transport.variables.set('product', 'sunstone')

    const result = await new XiaomiFastbootPreflightService().inspect(
      transport,
      plan(),
      new Map([['images/boot.img', new File([], 'boot.img')]]),
      preflightOptions()
    )

    expect(result.passed).toBe(false)
    expect(result.issues).toContainEqual(expect.objectContaining({ code: 'product-mismatch' }))
  })

  it('blocks locked and unknown bootloader states', async () => {
    const service = new XiaomiFastbootPreflightService()
    const locked = new MockFastbootTransport()
    locked.variables.set('unlocked', 'no')
    const unknown = new MockFastbootTransport()
    unknown.variables.set('unlocked', null)
    const files = new Map([['images/boot.img', new File([], 'boot.img')]])

    const lockedResult = await service.inspect(locked, plan(), files, preflightOptions())
    const unknownResult = await service.inspect(unknown, plan(), files, preflightOptions())

    expect(lockedResult.issues).toContainEqual(
      expect.objectContaining({ code: 'bootloader-locked' })
    )
    expect(unknownResult.issues).toContainEqual(
      expect.objectContaining({ code: 'bootloader-state-unknown' })
    )
  })

  it('blocks unverified TGZ and missing extracted images', async () => {
    const result = await new XiaomiFastbootPreflightService().inspect(
      new MockFastbootTransport(),
      plan(),
      new Map(),
      preflightOptions('not-calculated')
    )

    expect(result.passed).toBe(false)
    expect(result.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(['integrity-not-calculated', 'missing-files'])
    )
  })

  it('keeps format and wipe as explicit high-risk warnings instead of parser hard blocks', async () => {
    const unsafePlan = plan()
    unsafePlan.operations.push({ type: 'format', partition: 'userdata' }, { type: 'wipe' })

    const result = await new XiaomiFastbootPreflightService().inspect(
      new MockFastbootTransport(),
      unsafePlan,
      new Map([['images/boot.img', new File([], 'boot.img')]]),
      preflightOptions()
    )

    expect(result.passed).toBe(true)
    expect(result.issues).toEqual([])
    expect(result.policy.warnings).toContainEqual(expect.stringContaining('format'))
  })

  it('hard-blocks an unverified ROM when the device anti index is not zero', async () => {
    const transport = new MockFastbootTransport()
    transport.variables.set('anti', '1')
    const antiPlan = plan()
    antiPlan.operations.splice(1, 0, {
      type: 'assert-anti-rollback',
      packageVersion: 0,
      packageVersionSource: 'images/anti_version.txt',
      deviceVariable: 'anti',
      comparison: 'device-lte-package',
      missingDeviceValuePolicy: 'empty-as-zero',
      sourceScript: 'sea/flash_all.bat',
      sourceLineStart: 1,
      sourceLineEnd: 7
    })

    const result = await new XiaomiFastbootPreflightService().inspect(
      transport,
      antiPlan,
      new Map([['images/boot.img', new File([], 'boot.img')]]),
      preflightOptions('reference-unavailable')
    )

    expect(result.passed).toBe(false)
    expect(result.issues).toContainEqual(expect.objectContaining({ code: 'anti-rollback-failure' }))
  })

  it.each([
    ['0', true],
    ['', true],
    [null, true],
    ['2', false],
    ['invalid', false]
  ])('applies canonical BAT anti semantics for device anti=%s', async (anti, passed) => {
    const transport = new MockFastbootTransport()
    transport.variables.set('anti', anti)
    const antiPlan = plan()
    antiPlan.operations.splice(1, 0, {
      type: 'assert-anti-rollback',
      packageVersion: 1,
      packageVersionSource: 'images/anti_version.txt',
      deviceVariable: 'anti',
      comparison: 'device-lte-package',
      missingDeviceValuePolicy: 'empty-as-zero',
      sourceScript: 'sea/flash_all.bat',
      sourceLineStart: 1,
      sourceLineEnd: 7
    })

    const result = await new XiaomiFastbootPreflightService().inspect(
      transport,
      antiPlan,
      new Map([['images/boot.img', new File([], 'boot.img')]]),
      preflightOptions()
    )

    expect(result.passed).toBe(passed)
    expect(Boolean(result.resolvedPlan)).toBe(passed)
  })

  it('resolves CRC exactly once before returning the immutable execution plan', async () => {
    const transport = new MockFastbootTransport()
    transport.variables.set('crc', '1')
    const conditionalPlan = plan()
    conditionalPlan.operations.splice(1, 0, {
      type: 'conditional',
      condition: {
        type: 'fastboot-variable-equals',
        variable: 'crc',
        expectedValue: '1',
        missingValuePolicy: 'condition-false'
      },
      then: [
        { type: 'flash', partition: 'crclist', archivePath: 'images/crclist.txt' },
        {
          type: 'flash',
          partition: 'sparsecrclist',
          archivePath: 'images/sparsecrclist.txt'
        }
      ],
      else: [],
      sourceScript: 'sea/flash_all.bat',
      sourceLineStart: 10,
      sourceLineEnd: 13
    })
    conditionalPlan.referencedFiles.push('images/crclist.txt', 'images/sparsecrclist.txt')
    const files = new Map([
      ['images/boot.img', new File([], 'boot.img')],
      ['images/crclist.txt', new File([], 'crclist.txt')],
      ['images/sparsecrclist.txt', new File([], 'sparsecrclist.txt')]
    ])

    const result = await new XiaomiFastbootPreflightService().inspect(
      transport,
      conditionalPlan,
      files,
      preflightOptions()
    )

    expect(result.resolvedPlan?.operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'flash', partition: 'crclist' }),
        expect.objectContaining({ type: 'flash', partition: 'sparsecrclist' })
      ])
    )
    expect(transport.variableReads.filter((name) => name === 'crc')).toHaveLength(1)
    expect(Object.isFrozen(result.resolvedPlan?.operations)).toBe(true)
  })
})
