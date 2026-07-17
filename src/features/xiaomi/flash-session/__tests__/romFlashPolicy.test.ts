import { describe, expect, it } from 'vitest'

import type { RomIntegrityEvidence } from '@/core/download/RomIntegrity'

import type { XiaomiFlashPlan } from '../../flash-plan/types'
import { evaluateRomFlashPolicy } from '../services/romFlashPolicy'
import type { RomFlashPolicyContext } from '../types'

function plan(overrides: Partial<XiaomiFlashPlan> = {}): XiaomiFlashPlan {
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
    compatibilityCandidate: false,
    ...overrides,
    vendorCommandWarnings: overrides.vendorCommandWarnings ?? []
  }
}

function integrity(status: RomIntegrityEvidence['status']): RomIntegrityEvidence {
  return {
    status,
    calculatedMd5: status === 'not-calculated' ? null : 'a'.repeat(32),
    calculatedSha256: status === 'not-calculated' ? null : 'b'.repeat(64),
    checksumReferenceSource: 'XiaomiFirmwareUpdater',
    fileSizeBytes: 6_000_000_000,
    sizeCheckPassed: true
  }
}

function context(
  status: RomIntegrityEvidence['status'],
  overrides: Partial<RomFlashPolicyContext> = {}
): RomFlashPolicyContext {
  return {
    integrity: integrity(status),
    plan: plan(),
    missingExtractedFiles: [],
    tgzSafetyPassed: true,
    sourceSafetyPassed: true,
    productMatches: true,
    bootloaderState: 'unlocked',
    antiRollbackPolicyPassed: true,
    allowUnverifiedRomOverride: true,
    unverifiedRomOverrideAccepted: false,
    ...overrides
  }
}

describe('evaluateRomFlashPolicy', () => {
  it('allows a trusted checksum match through the existing safety gates', () => {
    const decision = evaluateRomFlashPolicy(context('trusted-match'))

    expect(decision.allowed).toBe(true)
    expect(decision.overrideRequired).toBe(false)
    expect(decision.lockAllowed).toBe(true)
  })

  it('permanently blocks a trusted checksum mismatch even if an override is marked accepted', () => {
    const decision = evaluateRomFlashPolicy(
      context('trusted-mismatch', { unverifiedRomOverrideAccepted: true })
    )

    expect(decision.allowed).toBe(false)
    expect(decision.hardBlockReasons).toContainEqual(
      expect.objectContaining({ code: 'checksum-mismatch' })
    )
  })

  it('blocks an integrity result that has not been calculated', () => {
    const decision = evaluateRomFlashPolicy(context('not-calculated'))

    expect(decision.allowed).toBe(false)
    expect(decision.hardBlockReasons).toContainEqual(
      expect.objectContaining({ code: 'integrity-not-calculated' })
    )
  })

  it('offers authorization only for reference-unavailable and allows it after acceptance', () => {
    const before = evaluateRomFlashPolicy(context('reference-unavailable'))
    const after = evaluateRomFlashPolicy(
      context('reference-unavailable', { unverifiedRomOverrideAccepted: true })
    )

    expect(before).toMatchObject({ allowed: false, overrideRequired: true, lockAllowed: false })
    expect(before.hardBlockReasons).toEqual([])
    expect(after).toMatchObject({ allowed: true, overrideRequired: true, lockAllowed: false })
  })

  it('does not let the override bypass product or script safety failures', () => {
    const unsafePlan = plan({ executable: false })
    const decision = evaluateRomFlashPolicy(
      context('reference-unavailable', {
        plan: unsafePlan,
        productMatches: false,
        sourceSafetyPassed: false,
        unverifiedRomOverrideAccepted: true
      })
    )

    expect(decision.allowed).toBe(false)
    expect(decision.hardBlockReasons.map((item) => item.code)).toEqual(
      expect.arrayContaining(['plan-not-executable', 'product-mismatch', 'unsafe-source'])
    )
  })

  it('permanently blocks missing files, locked bootloader, and anti-rollback failure', () => {
    const decision = evaluateRomFlashPolicy(
      context('reference-unavailable', {
        integrity: { ...integrity('reference-unavailable'), sizeCheckPassed: false },
        missingExtractedFiles: ['images/boot.img'],
        tgzSafetyPassed: false,
        bootloaderState: 'locked',
        antiRollbackPolicyPassed: false,
        unverifiedRomOverrideAccepted: true
      })
    )

    expect(decision.allowed).toBe(false)
    expect(decision.hardBlockReasons.map((item) => item.code)).toEqual(
      expect.arrayContaining([
        'file-size-unverified',
        'tgz-safety-failed',
        'missing-files',
        'bootloader-locked',
        'anti-rollback-failure'
      ])
    )
  })

  it('forbids every lock plan when the checksum reference is unavailable', () => {
    const lockPlan = plan({
      mode: 'clean-all-and-lock',
      operations: [
        { type: 'assert-product', allowedProducts: ['sea'] },
        { type: 'flash', partition: 'boot', archivePath: 'images/boot.img' },
        { type: 'lock-bootloader', command: 'flashing lock' }
      ],
      effects: {
        ...plan().effects,
        locksBootloader: true
      }
    })
    const decision = evaluateRomFlashPolicy(
      context('reference-unavailable', {
        plan: lockPlan,
        unverifiedRomOverrideAccepted: true
      })
    )

    expect(decision.allowed).toBe(false)
    expect(decision.lockAllowed).toBe(false)
    expect(decision.hardBlockReasons).toContainEqual(
      expect.objectContaining({ code: 'unverified-rom-lock-forbidden' })
    )
  })

  it('does not allow URL or localStorage-like input to replace the build flag', () => {
    const decision = evaluateRomFlashPolicy(
      context('reference-unavailable', {
        allowUnverifiedRomOverride: false,
        unverifiedRomOverrideAccepted: true
      })
    )

    expect(decision.allowed).toBe(false)
    expect(decision.hardBlockReasons).toContainEqual(
      expect.objectContaining({ code: 'unverified-rom-override-disabled' })
    )
  })
})
