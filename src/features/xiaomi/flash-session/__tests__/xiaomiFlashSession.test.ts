import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'

import type { RomIntegrityEvidence } from '@/core/download/RomIntegrity'

import type { XiaomiFlashPlan } from '../../flash-plan/types'
import {
  XiaomiImageExtractor,
  type XiaomiExtractionDirectoryHandle
} from '../../package/services/XiaomiImageExtractor'
import type { XiaomiPackageInspection } from '../../package/types'
import { ExtractedFileFlashImageSource } from '../../package/services/FlashImageSource'
import { XiaomiFastbootPreflightService } from '../services/XiaomiFastbootPreflightService'
import { XiaomiFlashExecutor } from '../services/XiaomiFlashExecutor'
import { XiaomiFlashRuntimeSession } from '../services/XiaomiFlashRuntimeSession'
import { XiaomiLocalTgzVerifier } from '../services/XiaomiLocalTgzVerifier'
import { createXiaomiFlashSessionStore } from '../stores/xiaomiFlashSession'
import { MockFastbootTransport } from './mockFastbootTransport'

const testPhysicalCapabilities = {
  physicalFlashingEnabled: true,
  destructiveOperationsEnabled: true,
  bootloaderStateChangesEnabled: true,
  modeTransitionsEnabled: true
} as const

class FakeVerifier extends XiaomiLocalTgzVerifier {
  override verify(_file: File, expectedMd5: string | null): Promise<RomIntegrityEvidence> {
    return Promise.resolve({
      status: expectedMd5 ? 'trusted-match' : 'reference-unavailable',
      calculatedMd5: expectedMd5?.toLowerCase() ?? 'a'.repeat(32),
      calculatedSha256: 'b'.repeat(64),
      checksumReferenceSource: 'XiaomiFirmwareUpdater',
      fileSizeBytes: 6_000_000_000,
      sizeCheckPassed: true
    })
  }
}

class FakeExtractor extends XiaomiImageExtractor {
  override extract() {
    const file = new File([], 'boot.img')
    const source = new ExtractedFileFlashImageSource({
      archivePath: 'images/boot.img',
      filename: file.name,
      size: file.size,
      getFile: () => Promise.resolve(file)
    })
    return Promise.resolve({
      files: new Map([['images/boot.img', file]]),
      sources: new Map([['images/boot.img', source]]),
      extractedAt: new Date(0).toISOString(),
      cleanup: () => Promise.resolve()
    })
  }
}

function plan(): XiaomiFlashPlan {
  return {
    mode: 'clean-all-and-lock',
    policyMode: 'strict',
    canonicalScript: 'sea/flash_all_lock.bat',
    sourceScript: 'sea/flash_all_lock.bat',
    shellScript: null,
    operations: [
      { type: 'assert-product', allowedProducts: ['sea'] },
      { type: 'flash', partition: 'boot', archivePath: 'images/boot.img' },
      { type: 'lock-bootloader', command: 'flashing lock' }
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
      locksBootloader: true,
      changesSlot: false,
      requiresFastbootd: false,
      flashesCriticalPartitions: true,
      containsVendorCommands: false
    },
    executable: true,
    compatibilityCandidate: false
  }
}

function unverifiedPlan(): XiaomiFlashPlan {
  const value = plan()
  return {
    ...value,
    mode: 'clean-all',
    operations: value.operations.filter((operation) => operation.type !== 'lock-bootloader'),
    effects: { ...value.effects, locksBootloader: false }
  }
}

function vendorPlan(): XiaomiFlashPlan {
  const value = unverifiedPlan()
  return {
    ...value,
    policyMode: 'miflash-compatibility',
    operations: [
      { type: 'assert-product', allowedProducts: ['sea'] },
      {
        type: 'fastboot-command',
        namespace: 'oem',
        command: 'cdms',
        args: [],
        rawCommand: 'oem cdms',
        risk: 'vendor-state-change',
        sourceScript: 'sea/flash_all.bat',
        sourceLine: 20
      },
      { type: 'flash', partition: 'boot', archivePath: 'images/boot.img' }
    ],
    effects: { ...value.effects, containsVendorCommands: true },
    compatibilityCandidate: true
  }
}

const inspection: XiaomiPackageInspection = {
  filename: 'sea.tgz',
  entries: [{ path: 'sea/images/boot.img', size: 0, type: 'file' }],
  scripts: [],
  antiRollback: null,
  totalUncompressedBytes: 0,
  inspectedAt: new Date(0).toISOString()
}

const unusedDirectory = {} as XiaomiExtractionDirectoryHandle

describe('xiaomiFlashSession store', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('requires a second codename confirmation before executing lock', async () => {
    const transport = new MockFastbootTransport()
    const useStore = createXiaomiFlashSessionStore(
      {
        runtime: new XiaomiFlashRuntimeSession(transport),
        preflight: new XiaomiFastbootPreflightService(),
        executor: new XiaomiFlashExecutor(),
        extractor: new FakeExtractor(),
        verifier: new FakeVerifier(),
        allowUnverifiedRomOverride: true,
        physicalCapabilities: testPhysicalCapabilities
      },
      'flash-session-lock-test'
    )
    const store = useStore()
    const selectedPlan = plan()

    await store.verifyPackage(
      new File([Uint8Array.from([1])], 'sea.tgz'),
      '11111111111111111111111111111111',
      '1 B',
      'sea',
      'XiaomiFirmwareUpdater',
      true
    )
    await store.extractImages(inspection, selectedPlan, unusedDirectory)
    await store.connectAndPreflight()
    if (!store.activeResolvedPlan) throw new Error('resolved plan missing')
    store.confirmResolvedPlan(store.activeResolvedPlan.resolutionHash, false)
    await store.startFlashing()

    expect(store.state).toBe('awaiting-lock-confirmation')
    expect(transport.calls).not.toContain('lock:flashing lock')

    await store.confirmBootloaderLock('wrong', true)
    expect(transport.calls).not.toContain('lock:flashing lock')

    await store.confirmBootloaderLock('sea', true)
    expect(store.state).toBe('completed')
    expect(transport.calls).toContain('lock:flashing lock')
    expect(await store.exportLogs(false).text()).not.toContain('serial')
  })

  it('never executes lock after a main operation fails', async () => {
    const transport = new MockFastbootTransport()
    transport.failOn = 'flash:boot'
    const useStore = createXiaomiFlashSessionStore(
      {
        runtime: new XiaomiFlashRuntimeSession(transport),
        preflight: new XiaomiFastbootPreflightService(),
        executor: new XiaomiFlashExecutor(),
        extractor: new FakeExtractor(),
        verifier: new FakeVerifier(),
        allowUnverifiedRomOverride: true,
        physicalCapabilities: testPhysicalCapabilities
      },
      'flash-session-failure-test'
    )
    const store = useStore()

    await store.verifyPackage(
      new File([Uint8Array.from([1])], 'sea.tgz'),
      '11111111111111111111111111111111',
      '1 B',
      'sea',
      'XiaomiFirmwareUpdater',
      true
    )
    await store.extractImages(inspection, plan(), unusedDirectory)
    await store.connectAndPreflight()
    if (!store.activeResolvedPlan) throw new Error('resolved plan missing')
    store.confirmResolvedPlan(store.activeResolvedPlan.resolutionHash, false)
    await store.startFlashing()

    expect(store.state).toBe('failed')
    expect(transport.calls.some((call) => call.startsWith('lock:'))).toBe(false)
  })

  it('requires three acknowledgements and the exact codename for an unverified ROM', async () => {
    const transport = new MockFastbootTransport()
    transport.variables.set('anti', '0')
    const useStore = createXiaomiFlashSessionStore(
      {
        runtime: new XiaomiFlashRuntimeSession(transport),
        preflight: new XiaomiFastbootPreflightService(),
        executor: new XiaomiFlashExecutor(),
        extractor: new FakeExtractor(),
        verifier: new FakeVerifier(),
        allowUnverifiedRomOverride: true,
        physicalCapabilities: testPhysicalCapabilities
      },
      'flash-session-unverified-authorization'
    )
    const store = useStore()

    await store.verifyPackage(
      new File([Uint8Array.from([1])], 'sea-local.tgz'),
      null,
      '6 GB',
      'sea',
      'XiaomiFirmwareUpdater',
      true
    )
    await store.extractImages(inspection, unverifiedPlan(), unusedDirectory)
    await store.connectAndPreflight()

    expect(store.state).toBe('awaiting-unverified-rom-authorization')

    store.authorizeUnverifiedRom('sea', {
      understandsNoTrustedChecksum: true,
      understandsLocalHashesAreNotOfficial: false,
      acceptsDeviceRiskAndNoRelock: true
    })
    expect(store.state).toBe('awaiting-unverified-rom-authorization')

    store.authorizeUnverifiedRom('wrong', {
      understandsNoTrustedChecksum: true,
      understandsLocalHashesAreNotOfficial: true,
      acceptsDeviceRiskAndNoRelock: true
    })
    expect(store.state).toBe('awaiting-unverified-rom-authorization')

    store.authorizeUnverifiedRom('sea', {
      understandsNoTrustedChecksum: true,
      understandsLocalHashesAreNotOfficial: true,
      acceptsDeviceRiskAndNoRelock: true
    })
    expect(store.state).toBe('plan-ready')
    const exported = JSON.parse(await store.exportLogs(false).text()) as Record<string, unknown>
    expect(exported.unverifiedRomOverrideAccepted).toBe(true)
    expect(exported.acknowledgementTimestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  it('exports local hashes and authorization metadata without serial or local paths', async () => {
    const transport = new MockFastbootTransport()
    transport.variables.set('anti', '0')
    const useStore = createXiaomiFlashSessionStore(
      {
        runtime: new XiaomiFlashRuntimeSession(transport),
        preflight: new XiaomiFastbootPreflightService(),
        executor: new XiaomiFlashExecutor(),
        extractor: new FakeExtractor(),
        verifier: new FakeVerifier(),
        allowUnverifiedRomOverride: true,
        physicalCapabilities: testPhysicalCapabilities
      },
      'flash-session-unverified-log'
    )
    const store = useStore()

    await store.verifyPackage(
      new File([Uint8Array.from([1])], 'C-users-lokey-private-sea.tgz'),
      null,
      '6 GB',
      'sea',
      'XiaomiFirmwareUpdater',
      true
    )
    await store.extractImages(inspection, unverifiedPlan(), unusedDirectory)
    await store.connectAndPreflight()
    store.authorizeUnverifiedRom('sea', {
      understandsNoTrustedChecksum: true,
      understandsLocalHashesAreNotOfficial: true,
      acceptsDeviceRiskAndNoRelock: true
    })

    const exported = JSON.parse(await store.exportLogs(false).text()) as Record<string, unknown>

    expect(exported).toMatchObject({
      integrityStatus: 'reference-unavailable',
      calculatedMd5: 'a'.repeat(32),
      calculatedSha256: 'b'.repeat(64),
      checksumReferenceSource: 'XiaomiFirmwareUpdater',
      unverifiedRomOverrideAccepted: true,
      selectedMode: 'clean-all'
    })
    expect(exported.acknowledgementTimestamp).toEqual(expect.any(String))
    const text = JSON.stringify(exported).toLowerCase()
    expect(text).not.toContain('serial')
    expect(text).not.toContain('c-users-lokey')
    expect(text).not.toContain('private-sea.tgz')
  })

  it('requires a matching resolved-plan hash and an independent OEM confirmation', async () => {
    localStorage.setItem('vendorCommandConfirmed', 'true')
    const blockedTransport = new MockFastbootTransport()
    const blockedUseStore = createXiaomiFlashSessionStore(
      {
        runtime: new XiaomiFlashRuntimeSession(blockedTransport),
        preflight: new XiaomiFastbootPreflightService(),
        executor: new XiaomiFlashExecutor(),
        extractor: new FakeExtractor(),
        verifier: new FakeVerifier(),
        allowUnverifiedRomOverride: true,
        physicalCapabilities: testPhysicalCapabilities
      },
      'flash-session-oem-blocked'
    )
    const blockedStore = blockedUseStore()
    await blockedStore.verifyPackage(
      new File([Uint8Array.from([1])], 'sea.tgz'),
      '11111111111111111111111111111111',
      '1 B',
      'sea',
      'XiaomiFirmwareUpdater',
      true
    )
    await blockedStore.extractImages(inspection, vendorPlan(), unusedDirectory)
    await blockedStore.connectAndPreflight()
    if (!blockedStore.activeResolvedPlan) throw new Error('resolved plan missing')
    blockedStore.confirmResolvedPlan(blockedStore.activeResolvedPlan.resolutionHash, false)
    await blockedStore.startFlashing()

    expect(blockedStore.state).toBe('failed')
    expect(blockedTransport.calls).not.toContain('oem cdms')

    const allowedTransport = new MockFastbootTransport()
    const allowedUseStore = createXiaomiFlashSessionStore(
      {
        runtime: new XiaomiFlashRuntimeSession(allowedTransport),
        preflight: new XiaomiFastbootPreflightService(),
        executor: new XiaomiFlashExecutor(),
        extractor: new FakeExtractor(),
        verifier: new FakeVerifier(),
        allowUnverifiedRomOverride: true,
        physicalCapabilities: testPhysicalCapabilities
      },
      'flash-session-oem-allowed'
    )
    const allowedStore = allowedUseStore()
    await allowedStore.verifyPackage(
      new File([Uint8Array.from([1])], 'sea.tgz'),
      '11111111111111111111111111111111',
      '1 B',
      'sea',
      'XiaomiFirmwareUpdater',
      true
    )
    await allowedStore.extractImages(inspection, vendorPlan(), unusedDirectory)
    await allowedStore.connectAndPreflight()
    if (!allowedStore.activeResolvedPlan) throw new Error('resolved plan missing')
    allowedStore.confirmResolvedPlan(allowedStore.activeResolvedPlan.resolutionHash, true)
    await allowedStore.startFlashing()

    expect(allowedStore.state).toBe('completed')
    expect(allowedTransport.calls).toContain('oem cdms')
    expect(allowedTransport.calls.indexOf('oem cdms')).toBeLessThan(
      allowedTransport.calls.indexOf('flash:boot')
    )
    localStorage.removeItem('vendorCommandConfirmed')
  })
})
