import { describe, expect, it, vi } from 'vitest'

import type { RomIntegrityEvidence } from '@/core/download/RomIntegrity'
import { RomIntegrityEvidenceService } from '@/core/download/RomIntegrityEvidenceService'
import { FastbootTransportError } from '@/core/transports/fastboot/FastbootTransportError'

import type { XiaomiFlashPlan, XiaomiResolvedFlashOperation } from '../../flash-plan/types'
import { ExtractedFileFlashImageSource } from '../../package/services/FlashImageSource'
import type { FlashImageSource } from '../../package/services/FlashImageSource'
import { XiaomiImageExtractor } from '../../package/services/XiaomiImageExtractor'
import type { XiaomiPackageInspection } from '../../package/types'
import type {
  PhysicalFastbootCapabilities,
  PhysicalFastbootConfirmationInput,
  PhysicalFastbootUiEvent
} from '../physicalTypes'
import { PhysicalFastbootDryRunService } from '../services/PhysicalFastbootDryRunService'
import {
  PhysicalFastbootUiOrchestrationError,
  PhysicalFastbootUiOrchestrator,
  type PhysicalFastbootSessionDraft
} from '../services/PhysicalFastbootUiOrchestrator'
import { MockFastbootTransport } from './mockFastbootTransport'

const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
const allCapabilities: PhysicalFastbootCapabilities = {
  physicalFlashingEnabled: true,
  destructiveOperationsEnabled: true,
  bootloaderStateChangesEnabled: true,
  modeTransitionsEnabled: true
}
const allConfirmations: PhysicalFastbootConfirmationInput = {
  generalConfirmed: true,
  destructiveConfirmed: true,
  bootloaderStateConfirmed: true,
  modeTransitionConfirmed: true,
  vendorCommandsConfirmed: true
}

function integrity(): RomIntegrityEvidence {
  return {
    status: 'trusted-match',
    calculatedMd5: 'a'.repeat(32),
    calculatedSha256: null,
    checksumReferenceSource: 'XiaomiFirmwareUpdater',
    fileSizeBytes: 0,
    sizeCheckPassed: true
  }
}

function plan(
  product = 'opal',
  operations: XiaomiFlashPlan['operations'] = [
    { type: 'assert-product', allowedProducts: [product] },
    { type: 'flash', partition: 'boot', archivePath: 'images/boot.img' }
  ]
): XiaomiFlashPlan {
  return {
    mode: 'clean-all',
    policyMode: 'miflash-compatibility',
    canonicalScript: `${product}/flash_all.bat`,
    sourceScript: `${product}/flash_all.bat`,
    shellScript: null,
    operations,
    referencedFiles: operations.flatMap((operation) =>
      operation.type === 'flash' ? [operation.archivePath] : []
    ),
    missingFiles: [],
    issues: [],
    vendorCommandWarnings: [],
    unsupportedLines: [],
    ignoredLines: [],
    expectedProducts: [product],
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
      containsVendorCommands: operations.some((operation) => operation.type === 'fastboot-command')
    },
    executable: true,
    compatibilityCandidate: true
  }
}

function imageSource(path: string): FlashImageSource {
  const file = new File([new Uint8Array([1, 2, 3])], path.split('/').at(-1) ?? 'image.img')
  return new ExtractedFileFlashImageSource({
    archivePath: path,
    filename: file.name,
    size: file.size,
    getFile: () => Promise.resolve(file)
  })
}

class FixtureExtractor extends XiaomiImageExtractor {
  override extract(_source: File, _inspection: XiaomiPackageInspection, selected: XiaomiFlashPlan) {
    const files = new Map<string, File>()
    const sources = new Map<string, FlashImageSource>()
    for (const path of selected.referencedFiles) {
      const source = imageSource(path)
      sources.set(path, source)
      files.set(path, new File([new Uint8Array(source.size)], source.filename))
    }
    return Promise.resolve({
      files,
      sources,
      extractedAt: new Date(0).toISOString(),
      cleanup: vi.fn(() => Promise.resolve())
    })
  }
}

function createFixture(
  options: {
    product?: string
    operations?: XiaomiFlashPlan['operations']
    events?: PhysicalFastbootUiEvent[]
  } = {}
) {
  const product = options.product ?? 'opal'
  const file = new File([], `${product}.tgz`, { lastModified: 100 })
  const selectedPlan = plan(product, options.operations)
  const inspection: XiaomiPackageInspection = {
    filename: file.name,
    entries: [],
    scripts: [
      {
        path: selectedPlan.canonicalScript as string,
        basename: 'flash_all.bat',
        content: '@echo off'
      }
    ],
    antiRollback: null,
    totalUncompressedBytes: 0,
    inspectedAt: new Date(0).toISOString()
  }
  const evidenceService = new RomIntegrityEvidenceService()
  const evidence = evidenceService.create(file, integrity(), {
    archiveInspectionHash: 'inspection-hash',
    scriptHashes: { [selectedPlan.canonicalScript as string]: 'script-hash' },
    firstMegabyteSha256: EMPTY_SHA256,
    lastMegabyteSha256: EMPTY_SHA256
  })
  const transport = new MockFastbootTransport()
  transport.variables.set('product', product)
  transport.variables.set('unlocked', 'yes')
  const events = options.events ?? []
  let transportFactoryCalls = 0
  const orchestrator = new PhysicalFastbootUiOrchestrator({
    createTransport: () => {
      transportFactoryCalls += 1
      return transport
    },
    dryRunService: new PhysicalFastbootDryRunService(undefined, new FixtureExtractor()),
    evidenceService,
    physicalValidationModeEnabled: true,
    onEvent: (event) => events.push(event)
  })
  const draft: PhysicalFastbootSessionDraft = {
    rom: { codename: product, version: 'V1', filename: file.name, expectedMd5: 'a'.repeat(32) },
    archive: {
      file,
      fileToken: evidence.fileToken,
      integrityEvidence: evidence,
      inspection
    },
    plan: {
      mode: selectedPlan.mode,
      parsedPlan: selectedPlan,
      canonicalScript: selectedPlan.canonicalScript as string
    },
    capabilities: allCapabilities
  }
  return {
    orchestrator,
    transport,
    draft,
    file,
    evidence,
    events,
    getTransportFactoryCalls: () => transportFactoryCalls
  }
}

const trustedPolicy = {
  sourceSafetyPassed: true,
  allowUnverifiedRomOverride: false,
  unverifiedRomOverrideAccepted: false
}

describe('PhysicalFastbootUiOrchestrator browser boundary', () => {
  it('creates WebUSB transport only from an explicit connect call and never creates a second one', async () => {
    const fixture = createFixture()
    expect(fixture.getTransportFactoryCalls()).toBe(0)
    expect(fixture.transport.calls).toEqual([])

    await fixture.orchestrator.connectDevice()
    await fixture.orchestrator.connectDevice()

    expect(fixture.getTransportFactoryCalls()).toBe(1)
    expect(fixture.transport.calls).toEqual(['connect'])
  })

  it.each([
    ['cancelled', 'usb-selection-cancelled', '已取消選擇 Fastboot 裝置。'],
    ['unsupported', 'browser-unsupported', '此瀏覽器不支援 WebUSB。']
  ] as const)('preserves the %s connection category', async (code, category, message) => {
    const fixture = createFixture()
    vi.spyOn(fixture.transport, 'connect').mockRejectedValueOnce(
      new FastbootTransportError(code, message)
    )

    await expect(fixture.orchestrator.connectDevice()).rejects.toMatchObject({
      category,
      message
    })
    expect(fixture.transport.calls).toEqual([])
  })

  it('requires the same File token/evidence and rejects a different selected mode', async () => {
    const fixture = createFixture()
    await fixture.orchestrator.connectDevice()

    expect(() =>
      fixture.orchestrator.createSessionInput({
        ...fixture.draft,
        archive: { ...fixture.draft.archive, fileToken: 'different' }
      })
    ).toThrowError(PhysicalFastbootUiOrchestrationError)
    expect(() =>
      fixture.orchestrator.createSessionInput({
        ...fixture.draft,
        plan: { ...fixture.draft.plan, mode: 'save-user-data' }
      })
    ).toThrowError(PhysicalFastbootUiOrchestrationError)
  })

  it('rejects a new File object even if its metadata and filename are identical', async () => {
    const fixture = createFixture()
    await fixture.orchestrator.connectDevice()
    fixture.orchestrator.setExtractionDirectory({} as never)
    const replacement = new File([], fixture.file.name, { lastModified: fixture.file.lastModified })
    const input = fixture.orchestrator.createSessionInput({
      ...fixture.draft,
      archive: { ...fixture.draft.archive, file: replacement }
    })

    await expect(fixture.orchestrator.runDryRun(input, trustedPolicy)).rejects.toMatchObject({
      category: 'rom-identity-changed'
    })
  })

  it('completes OPAL dry-run without write calls and exposes md1img_b plus oem cdms', async () => {
    const operations: XiaomiFlashPlan['operations'] = [
      { type: 'assert-product', allowedProducts: ['opal'] },
      { type: 'flash', partition: 'boot', archivePath: 'images/boot.img' },
      { type: 'flash', partition: 'md1img_b', archivePath: 'images/md1img.img' },
      {
        type: 'fastboot-command',
        namespace: 'oem',
        command: 'cdms',
        args: [],
        rawCommand: 'oem cdms',
        risk: 'vendor-state-change',
        sourceScript: 'opal/flash_all.bat',
        sourceLine: 62
      }
    ]
    const fixture = createFixture({ operations })
    await fixture.orchestrator.connectDevice()
    fixture.orchestrator.setExtractionDirectory({} as never)
    const result = await fixture.orchestrator.runDryRun(
      fixture.orchestrator.createSessionInput(fixture.draft),
      trustedPolicy
    )

    expect(result.readiness.readyForDryRun).toBe(true)
    expect(result.resolvedPlan.operations.map(({ operation }) => operation.type)).toEqual([
      'flash',
      'flash',
      'fastboot-command'
    ])
    expect(result.resolvedPlan.operations[1]?.imageFilename).toBe('md1img.img')
    expect(
      result.resolvedPlan.operations.find(({ operation }) => operation.type === 'fastboot-command')
        ?.operation
    ).toMatchObject({ rawCommand: 'oem cdms' })
    expect(fixture.transport.calls).toEqual(['connect'])
  })

  it('uses exact Cepheus product matching in the UI dry-run session', async () => {
    const fixture = createFixture({ product: 'cepheus' })
    await fixture.orchestrator.connectDevice()
    fixture.orchestrator.setExtractionDirectory({} as never)
    const result = await fixture.orchestrator.runDryRun(
      fixture.orchestrator.createSessionInput(fixture.draft),
      trustedPolicy
    )
    expect(result.readiness.device.productMatches).toBe(true)

    fixture.transport.variables.set('product', 'cepheus_fake')
    await expect(
      fixture.orchestrator.runDryRun(
        fixture.orchestrator.createSessionInput(fixture.draft),
        trustedPolicy
      )
    ).rejects.toThrow('product')
  })

  it('binds confirmation to plan hash and file token and rejects reconstructed tokens', async () => {
    const fixture = createFixture()
    await fixture.orchestrator.connectDevice()
    fixture.orchestrator.setExtractionDirectory({} as never)
    const result = await fixture.orchestrator.runDryRun(
      fixture.orchestrator.createSessionInput(fixture.draft),
      trustedPolicy
    )
    const confirmation = fixture.orchestrator.prepareConfirmation(result, allConfirmations)
    expect(Object.isFrozen(confirmation)).toBe(true)
    expect(confirmation.planHash).toBe(result.resolvedPlan.planHash)
    expect(confirmation.fileToken).toBe(fixture.evidence.fileToken)

    await expect(
      fixture.orchestrator.execute({ ...confirmation }, { policy: trustedPolicy })
    ).rejects.toMatchObject({ category: 'confirmation-invalid' })
  })

  it('executes only through the constrained executor and emits progress without private identifiers', async () => {
    const fixture = createFixture()
    await fixture.orchestrator.connectDevice()
    fixture.orchestrator.setExtractionDirectory({} as never)
    const result = await fixture.orchestrator.runDryRun(
      fixture.orchestrator.createSessionInput(fixture.draft),
      trustedPolicy
    )
    const confirmation = fixture.orchestrator.prepareConfirmation(result, allConfirmations)
    const execution = await fixture.orchestrator.execute(confirmation, { policy: trustedPolicy })

    expect(execution.completed).toBe(true)
    expect(fixture.transport.calls).toEqual(['connect', 'flash:boot'])
    expect(fixture.events).toContainEqual(expect.objectContaining({ type: 'operation-started' }))
    expect(fixture.events).toContainEqual(expect.objectContaining({ type: 'transfer-progress' }))
    expect(JSON.stringify(fixture.events)).not.toContain('serial')
    expect(JSON.stringify(fixture.events)).not.toMatch(/[A-Z]:\\/)
  })

  it('invalidates confirmation and extracted images when the device is explicitly disconnected', async () => {
    const fixture = createFixture()
    await fixture.orchestrator.connectDevice()
    fixture.orchestrator.setExtractionDirectory({} as never)
    const result = await fixture.orchestrator.runDryRun(
      fixture.orchestrator.createSessionInput(fixture.draft),
      trustedPolicy
    )
    const confirmation = fixture.orchestrator.prepareConfirmation(result, allConfirmations)

    await fixture.orchestrator.disconnect()
    await expect(
      fixture.orchestrator.execute(confirmation, { policy: trustedPolicy })
    ).rejects.toMatchObject({ category: 'session-input-missing' })
    expect(fixture.transport.calls).toEqual(['connect', 'disconnect'])
  })

  it('stops the browser workflow on FAIL without sending later operations or reboot', async () => {
    const fixture = createFixture({
      operations: [
        { type: 'assert-product', allowedProducts: ['opal'] },
        { type: 'flash', partition: 'boot', archivePath: 'images/boot.img' },
        { type: 'erase', partition: 'metadata' },
        { type: 'reboot', target: 'system' }
      ]
    })
    await fixture.orchestrator.connectDevice()
    fixture.orchestrator.setExtractionDirectory({} as never)
    const result = await fixture.orchestrator.runDryRun(
      fixture.orchestrator.createSessionInput(fixture.draft),
      trustedPolicy
    )
    fixture.transport.failOn = 'erase:metadata'
    const confirmation = fixture.orchestrator.prepareConfirmation(result, allConfirmations)

    await expect(
      fixture.orchestrator.execute(confirmation, { policy: trustedPolicy })
    ).rejects.toMatchObject({ operationIndex: 1 })
    expect(fixture.transport.calls).toEqual(['connect', 'flash:boot', 'erase:metadata'])
    expect(fixture.events).toContainEqual(
      expect.objectContaining({ type: 'operation-failed', index: 1 })
    )
  })

  it('requires destructive and vendor confirmations before any operation is sent', async () => {
    const vendorOperation: XiaomiResolvedFlashOperation = {
      type: 'fastboot-command',
      namespace: 'oem',
      command: 'cdms',
      args: [],
      rawCommand: 'oem cdms',
      risk: 'vendor-state-change',
      sourceScript: 'opal/flash_all.bat',
      sourceLine: 10
    }
    const fixture = createFixture({
      operations: [
        { type: 'assert-product', allowedProducts: ['opal'] },
        { type: 'erase', partition: 'metadata' },
        vendorOperation
      ]
    })
    await fixture.orchestrator.connectDevice()
    fixture.orchestrator.setExtractionDirectory({} as never)
    const result = await fixture.orchestrator.runDryRun(
      fixture.orchestrator.createSessionInput(fixture.draft),
      trustedPolicy
    )
    const confirmation = fixture.orchestrator.prepareConfirmation(result, {
      ...allConfirmations,
      destructiveConfirmed: false,
      vendorCommandsConfirmed: false
    })

    await expect(
      fixture.orchestrator.execute(confirmation, { policy: trustedPolicy })
    ).rejects.toMatchObject({ category: 'confirmation-required' })
    expect(fixture.transport.calls).toEqual(['connect'])
  })

  it('waits for a user-triggered reconnect and preserves the immutable plan hash', async () => {
    const fixture = createFixture({
      operations: [
        { type: 'assert-product', allowedProducts: ['opal'] },
        { type: 'reboot', target: 'fastboot' }
      ]
    })
    await fixture.orchestrator.connectDevice()
    fixture.orchestrator.setExtractionDirectory({} as never)
    const result = await fixture.orchestrator.runDryRun(
      fixture.orchestrator.createSessionInput(fixture.draft),
      trustedPolicy
    )
    const confirmation = fixture.orchestrator.prepareConfirmation(result, allConfirmations)
    const executing = fixture.orchestrator.execute(confirmation, { policy: trustedPolicy })
    await vi.waitFor(() => {
      expect(fixture.events).toContainEqual({ type: 'reconnect-required', target: 'fastboot' })
    })
    fixture.transport.variables.set('is-userspace', 'yes')
    await fixture.orchestrator.reconnectDevice()
    await expect(executing).resolves.toMatchObject({ completed: true })

    expect(result.resolvedPlan.planHash).toBe(confirmation.planHash)
    expect(fixture.transport.calls).toEqual(['connect', 'reboot:fastboot', 'disconnect', 'connect'])
  })
})
