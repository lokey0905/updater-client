import { describe, expect, it } from 'vitest'

import type { RomIntegrityEvidence } from '@/core/download/RomIntegrity'

import type {
  ResolvedXiaomiFlashPlan,
  XiaomiFlashPlan,
  XiaomiResolvedFlashOperation
} from '../../flash-plan/types'
import { ExtractedFileFlashImageSource } from '../../package/services/FlashImageSource'
import type { FlashImageSource } from '../../package/services/FlashImageSource'
import { XiaomiImageExtractor } from '../../package/services/XiaomiImageExtractor'
import type { XiaomiPackageInspection } from '../../package/types'
import type {
  PhysicalExecutionConfirmations,
  PhysicalFastbootCapabilities,
  PhysicalResolvedFastbootPlan,
  PhysicalResolvedFlashOperation
} from '../physicalTypes'
import { FastbootPartitionResolver } from '../services/FastbootPartitionResolver'
import { PhysicalFastbootDryRunService } from '../services/PhysicalFastbootDryRunService'
import {
  PhysicalFastbootExecutionError,
  PhysicalFastbootExecutor
} from '../services/PhysicalFastbootExecutor'
import { PhysicalFastbootReadinessService } from '../services/PhysicalFastbootReadinessService'
import { MockFastbootTransport } from './mockFastbootTransport'

const allCapabilities: PhysicalFastbootCapabilities = {
  physicalFlashingEnabled: true,
  destructiveOperationsEnabled: true,
  bootloaderStateChangesEnabled: true,
  modeTransitionsEnabled: true
}

const confirmations: PhysicalExecutionConfirmations = {
  planHash: 'physical-hash',
  primaryConfirmed: true,
  destructiveConfirmed: true,
  bootloaderStateChangeConfirmed: true,
  modeTransitionConfirmed: true,
  vendorCommandsConfirmed: true
}

function integrity(status: RomIntegrityEvidence['status'] = 'trusted-match'): RomIntegrityEvidence {
  return {
    status,
    calculatedMd5: status === 'not-calculated' ? null : 'a'.repeat(32),
    calculatedSha256: status === 'not-calculated' ? null : 'b'.repeat(64),
    checksumReferenceSource: 'XiaomiFirmwareUpdater',
    fileSizeBytes: 3,
    sizeCheckPassed: true
  }
}

function parsedPlan(product = 'opal', operations?: XiaomiFlashPlan['operations']): XiaomiFlashPlan {
  const selectedOperations =
    operations ??
    ([
      { type: 'assert-product', allowedProducts: [product] },
      { type: 'flash', partition: 'boot', archivePath: 'images/boot.img' }
    ] satisfies XiaomiFlashPlan['operations'])
  return {
    mode: 'clean-all',
    policyMode: 'miflash-compatibility',
    canonicalScript: `${product}/flash_all.bat`,
    sourceScript: `${product}/flash_all.bat`,
    shellScript: null,
    operations: selectedOperations,
    referencedFiles: selectedOperations.flatMap((operation) =>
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
      containsVendorCommands: selectedOperations.some(
        (operation) => operation.type === 'fastboot-command'
      )
    },
    executable: true,
    compatibilityCandidate: true
  }
}

function baseResolvedPlan(
  operations: XiaomiResolvedFlashOperation[],
  product = 'opal'
): ResolvedXiaomiFlashPlan {
  return Object.freeze({
    mode: 'clean-all',
    policyMode: 'miflash-compatibility',
    canonicalScript: `${product}/flash_all.bat`,
    operations: Object.freeze(operations),
    referencedFiles: Object.freeze(
      operations.flatMap((operation) => (operation.type === 'flash' ? [operation.archivePath] : []))
    ),
    expectedProducts: Object.freeze([product]),
    resolvedVariables: Object.freeze({ product, anti: '0', crc: null }),
    resolutionHash: 'base-hash',
    resolvedAt: new Date(0).toISOString()
  })
}

function imageSource(path = 'images/boot.img', size = 3): FlashImageSource {
  const file = new File([new Uint8Array(size)], path.split('/').at(-1) ?? 'image.img')
  return new ExtractedFileFlashImageSource({
    archivePath: path,
    filename: file.name,
    size,
    getFile: () => Promise.resolve(file)
  })
}

function physicalPlan(
  operations: XiaomiResolvedFlashOperation[],
  sources = new Map<string, FlashImageSource>([['images/boot.img', imageSource()]])
): PhysicalResolvedFastbootPlan {
  const items: PhysicalResolvedFlashOperation[] = operations.map((operation, index) => ({
    index,
    operation,
    partition:
      'partition' in operation
        ? {
            scriptPartition: operation.partition,
            transportPartition: operation.partition,
            slot: null,
            resolution: 'literal'
          }
        : null,
    imageSize:
      operation.type === 'flash' ? (sources.get(operation.archivePath)?.size ?? null) : null,
    imageFilename:
      operation.type === 'flash' ? (sources.get(operation.archivePath)?.filename ?? null) : null
  }))
  return Object.freeze({
    canonicalScript: 'opal/flash_all.bat',
    parsedPlanHash: 'parsed-hash',
    baseResolvedPlanHash: 'base-hash',
    planHash: 'physical-hash',
    operations: Object.freeze(items),
    totalImageBytes: items.reduce((total, item) => total + (item.imageSize ?? 0), 0),
    createdAt: new Date(0).toISOString()
  })
}

describe('physical Fastboot partition resolution', () => {
  it('uses one resolver for flash and erase while preserving BAT order', async () => {
    const transport = new MockFastbootTransport()
    transport.variables.set('current-slot', 'a')
    transport.variables.set('slot-count', '2')
    transport.variables.set('has-slot:boot', 'yes')
    const source = imageSource()
    const result = await new FastbootPartitionResolver().resolve(
      transport,
      baseResolvedPlan([
        { type: 'flash', partition: 'boot', archivePath: 'images/boot.img' },
        { type: 'erase', partition: 'boot' },
        { type: 'set-active', slot: 'a' }
      ]),
      new Map([['images/boot.img', source]])
    )

    expect(result.operations.map((item) => item.operation.type)).toEqual([
      'flash',
      'erase',
      'set-active'
    ])
    expect(result.operations[0]?.partition?.transportPartition).toBe('boot_a')
    expect(result.operations[1]?.partition?.transportPartition).toBe('boot_a')
    expect(Object.isFrozen(result.operations)).toBe(true)
  })

  it('blocks slot-dependent partitions and set_active when slot information is unavailable', async () => {
    const transport = new MockFastbootTransport()
    transport.variables.set('current-slot', null)
    transport.variables.set('slot-count', null)
    transport.variables.set('has-slot:boot', 'yes')

    await expect(
      new FastbootPartitionResolver().resolve(
        transport,
        baseResolvedPlan([{ type: 'flash', partition: 'boot', archivePath: 'images/boot.img' }]),
        new Map([['images/boot.img', imageSource()]])
      )
    ).rejects.toThrow('current-slot')
    await expect(
      new FastbootPartitionResolver().resolve(
        transport,
        baseResolvedPlan([{ type: 'set-active', slot: 'a' }]),
        new Map()
      )
    ).rejects.toThrow('A/B')
  })
})

describe('physical Fastboot readiness', () => {
  it('allows dry-run while physical execution remains feature-gated', () => {
    const plan = parsedPlan()
    const source = imageSource()
    const resolved = physicalPlan(
      [{ type: 'flash', partition: 'boot', archivePath: 'images/boot.img' }],
      new Map([['images/boot.img', source]])
    )
    const transport = new MockFastbootTransport()
    transport.variables.set('product', 'opal')
    const report = new PhysicalFastbootReadinessService().evaluate({
      integrity: integrity(),
      evidenceReusable: true,
      fileIdentityValid: true,
      inventoryValid: true,
      parsedPlan: plan,
      parsedPlanHash: 'parsed-hash',
      resolvedPlan: resolved,
      imageSources: new Map([['images/boot.img', source]]),
      identity: {
        protocol: 'fastboot',
        product: 'opal',
        variables: Object.fromEntries(
          [...transport.variables].filter(([name]) =>
            [
              'product',
              'unlocked',
              'secure',
              'current-slot',
              'slot-count',
              'anti',
              'crc',
              'is-userspace',
              'max-download-size'
            ].includes(name)
          )
        ) as never
      },
      connected: true,
      capabilities: { ...allCapabilities, physicalFlashingEnabled: false }
    })

    expect(report.readyForDryRun).toBe(true)
    expect(report.readyForExecution).toBe(false)
    expect(report.plan.executionBlockingIssues).toContainEqual(
      expect.stringContaining('physicalFlashingEnabled')
    )
  })

  it.each([
    ['trusted-mismatch', '可信 checksum'],
    ['not-calculated', '尚未計算']
  ] as const)('blocks an invalid integrity status: %s', (status, expected) => {
    const report = new PhysicalFastbootReadinessService().evaluate({
      integrity: integrity(status),
      evidenceReusable: true,
      fileIdentityValid: true,
      inventoryValid: true,
      parsedPlan: parsedPlan(),
      parsedPlanHash: 'parsed-hash',
      resolvedPlan: null,
      imageSources: new Map(),
      identity: null,
      connected: false,
      capabilities: allCapabilities
    })
    expect(report.readyForDryRun).toBe(false)
    expect(report.plan.blockingIssues.join(' ')).toContain(expected)
  })
})

describe('feature-gated physical Fastboot executor', () => {
  it('executes immutable operations sequentially and only reboots after earlier operations succeed', async () => {
    const operations: XiaomiResolvedFlashOperation[] = [
      { type: 'flash', partition: 'boot', archivePath: 'images/boot.img' },
      { type: 'erase', partition: 'metadata' },
      { type: 'reboot', target: 'system' }
    ]
    const plan = physicalPlan(operations)
    const transport = new MockFastbootTransport()
    transport.connected = true
    const result = await new PhysicalFastbootExecutor().execute(transport, plan, {
      capabilities: allCapabilities,
      confirmations,
      imageSources: new Map([['images/boot.img', imageSource()]])
    })

    expect(result.completed).toBe(true)
    expect(transport.calls).toEqual(['flash:boot', 'erase:metadata', 'reboot:system'])
  })

  it('keeps partial physical validation scopes developer-only and bound to plan operations', async () => {
    const plan = physicalPlan([
      { type: 'flash', partition: 'boot', archivePath: 'images/boot.img' },
      { type: 'erase', partition: 'metadata' }
    ])
    const blockedTransport = new MockFastbootTransport()
    blockedTransport.connected = true
    await expect(
      new PhysicalFastbootExecutor().execute(blockedTransport, plan, {
        capabilities: allCapabilities,
        confirmations,
        imageSources: new Map([['images/boot.img', imageSource()]]),
        scope: { type: 'single-operation', operationIndex: 1 }
      })
    ).rejects.toMatchObject({ category: 'validation-mode-disabled' })
    expect(blockedTransport.calls).toEqual([])

    const validationTransport = new MockFastbootTransport()
    validationTransport.connected = true
    await new PhysicalFastbootExecutor().execute(validationTransport, plan, {
      capabilities: allCapabilities,
      confirmations,
      imageSources: new Map([['images/boot.img', imageSource()]]),
      scope: { type: 'single-operation', operationIndex: 1 },
      physicalValidationModeEnabled: true
    })
    expect(validationTransport.calls).toEqual(['erase:metadata'])
  })

  it('stops on FAIL without retrying or executing the final reboot', async () => {
    const plan = physicalPlan([
      { type: 'flash', partition: 'boot', archivePath: 'images/boot.img' },
      { type: 'erase', partition: 'metadata' },
      { type: 'reboot', target: 'system' }
    ])
    const transport = new MockFastbootTransport()
    transport.connected = true
    transport.failOn = 'erase:metadata'
    await expect(
      new PhysicalFastbootExecutor().execute(transport, plan, {
        capabilities: allCapabilities,
        confirmations,
        imageSources: new Map([['images/boot.img', imageSource()]])
      })
    ).rejects.toBeInstanceOf(PhysicalFastbootExecutionError)
    expect(transport.calls).toEqual(['flash:boot', 'erase:metadata'])
  })

  it('waits for the current operation and stops before the next after cancellation', async () => {
    const controller = new AbortController()
    const plan = physicalPlan([
      { type: 'flash', partition: 'boot', archivePath: 'images/boot.img' },
      { type: 'erase', partition: 'metadata' }
    ])
    const transport = new MockFastbootTransport()
    transport.connected = true
    const result = await new PhysicalFastbootExecutor().execute(transport, plan, {
      capabilities: allCapabilities,
      confirmations,
      imageSources: new Map([['images/boot.img', imageSource()]]),
      signal: controller.signal,
      onOperation: () => controller.abort()
    })
    expect(result.cancelRequested).toBe(true)
    expect(transport.calls).toEqual(['flash:boot'])
    expect(result.logs).toContainEqual(expect.objectContaining({ status: 'skipped-after-stop' }))
  })

  it('rechecks plan hash, destructive capability, and destructive confirmation in the executor', async () => {
    const plan = physicalPlan([{ type: 'erase', partition: 'metadata' }])
    const transport = new MockFastbootTransport()
    transport.connected = true
    const executor = new PhysicalFastbootExecutor()
    await expect(
      executor.execute(transport, plan, {
        capabilities: allCapabilities,
        confirmations: { ...confirmations, planHash: 'changed' },
        imageSources: new Map()
      })
    ).rejects.toMatchObject({ category: 'plan-hash-mismatch' })
    await expect(
      executor.execute(transport, plan, {
        capabilities: { ...allCapabilities, destructiveOperationsEnabled: false },
        confirmations,
        imageSources: new Map()
      })
    ).rejects.toMatchObject({ category: 'capability-disabled' })
    await expect(
      executor.execute(transport, plan, {
        capabilities: allCapabilities,
        confirmations: { ...confirmations, destructiveConfirmed: false },
        imageSources: new Map()
      })
    ).rejects.toMatchObject({ category: 'confirmation-required' })
    expect(transport.calls).toEqual([])
  })

  it.each<[XiaomiResolvedFlashOperation, PhysicalFastbootCapabilities, string]>([
    [
      { type: 'format', partition: 'userdata' },
      { ...allCapabilities, destructiveOperationsEnabled: false },
      'destructiveOperationsEnabled'
    ],
    [
      { type: 'wipe' },
      { ...allCapabilities, destructiveOperationsEnabled: false },
      'destructiveOperationsEnabled'
    ],
    [
      {
        type: 'fastboot-command',
        namespace: 'flashing',
        command: 'unlock',
        args: [],
        rawCommand: 'flashing unlock',
        risk: 'bootloader-unlock',
        sourceScript: 'opal/flash_all.bat',
        sourceLine: 70
      },
      { ...allCapabilities, bootloaderStateChangesEnabled: false },
      'bootloaderStateChangesEnabled'
    ],
    [
      {
        type: 'fastboot-command',
        namespace: 'oem',
        command: 'edl',
        args: [],
        rawCommand: 'oem edl',
        risk: 'mode-transition',
        sourceScript: 'opal/flash_all.bat',
        sourceLine: 71
      },
      { ...allCapabilities, modeTransitionsEnabled: false },
      'modeTransitionsEnabled'
    ]
  ])(
    'parses high-risk operation but blocks execution when its runtime capability is off',
    async (operation, capabilities, expectedCapability) => {
      const plan = physicalPlan([operation])
      const transport = new MockFastbootTransport()
      transport.connected = true
      await expect(
        new PhysicalFastbootExecutor().execute(transport, plan, {
          capabilities,
          confirmations,
          imageSources: new Map()
        })
      ).rejects.toMatchObject({ category: 'capability-disabled' })
      const decision = new PhysicalFastbootReadinessService().evaluate({
        integrity: integrity(),
        evidenceReusable: true,
        fileIdentityValid: true,
        inventoryValid: true,
        parsedPlan: parsedPlan('opal', [
          { type: 'assert-product', allowedProducts: ['opal'] },
          operation
        ]),
        parsedPlanHash: 'parsed-hash',
        resolvedPlan: plan,
        imageSources: new Map(),
        identity: null,
        connected: true,
        capabilities
      })
      expect(decision.plan.executionBlockingIssues.join(' ')).toContain(expectedCapability)
      expect(transport.calls).toEqual([])
    }
  )

  it('prevents a second executor from starting in the same session', async () => {
    let release!: () => void
    class DelayedTransport extends MockFastbootTransport {
      override flashPartition(): Promise<void> {
        this.calls.push('flash:boot')
        return new Promise((resolve) => {
          release = resolve
        })
      }
    }
    const transport = new DelayedTransport()
    transport.connected = true
    const executor = new PhysicalFastbootExecutor()
    const plan = physicalPlan([
      { type: 'flash', partition: 'boot', archivePath: 'images/boot.img' }
    ])
    const first = executor.execute(transport, plan, {
      capabilities: allCapabilities,
      confirmations,
      imageSources: new Map([['images/boot.img', imageSource()]])
    })
    await expect(
      executor.execute(transport, plan, {
        capabilities: allCapabilities,
        confirmations,
        imageSources: new Map([['images/boot.img', imageSource()]])
      })
    ).rejects.toMatchObject({ category: 'already-running' })
    release()
    await first
  })

  it('executes literal OEM from the plan and stops on OEM FAIL', async () => {
    const operation: XiaomiResolvedFlashOperation = {
      type: 'fastboot-command',
      namespace: 'oem',
      command: 'cdms',
      args: [],
      rawCommand: 'oem cdms',
      risk: 'vendor-state-change',
      sourceScript: 'opal/flash_all.bat',
      sourceLine: 62
    }
    const plan = physicalPlan([operation, { type: 'reboot', target: 'system' }])
    const transport = new MockFastbootTransport()
    transport.connected = true
    transport.failOn = 'oem cdms'
    await expect(
      new PhysicalFastbootExecutor().execute(transport, plan, {
        capabilities: allCapabilities,
        confirmations,
        imageSources: new Map()
      })
    ).rejects.toBeInstanceOf(PhysicalFastbootExecutionError)
    expect(transport.calls).toEqual(['oem cdms'])
  })

  it('keeps bootloader state changes in an independent second phase with the same plan hash', async () => {
    const plan = physicalPlan([
      { type: 'flash', partition: 'boot', archivePath: 'images/boot.img' },
      { type: 'lock-bootloader', command: 'flashing lock' },
      { type: 'reboot', target: 'system' }
    ])
    const transport = new MockFastbootTransport()
    transport.connected = true
    const executor = new PhysicalFastbootExecutor()
    await executor.execute(transport, plan, {
      capabilities: allCapabilities,
      confirmations: { ...confirmations, bootloaderStateChangeConfirmed: false },
      imageSources: new Map([['images/boot.img', imageSource()]]),
      scope: { type: 'before-bootloader-state-change' }
    })
    expect(transport.calls).toEqual(['flash:boot'])

    await executor.execute(transport, plan, {
      capabilities: allCapabilities,
      confirmations,
      imageSources: new Map([['images/boot.img', imageSource()]]),
      scope: { type: 'bootloader-state-change-phase' }
    })
    expect(transport.calls).toEqual(['flash:boot', 'flashing lock', 'reboot:system'])
    expect(plan.planHash).toBe(confirmations.planHash)
  })
})

class FixtureExtractor extends XiaomiImageExtractor {
  override extract(_source: File, _inspection: XiaomiPackageInspection, plan: XiaomiFlashPlan) {
    const files = new Map<string, File>()
    const sources = new Map<string, FlashImageSource>()
    for (const path of plan.referencedFiles) {
      const source = imageSource(path)
      sources.set(path, source)
      files.set(path, new File([new Uint8Array(source.size)], source.filename))
    }
    return Promise.resolve({
      files,
      sources,
      extractedAt: new Date(0).toISOString(),
      cleanup: () => Promise.resolve()
    })
  }
}

describe('physical dry-run fixtures', () => {
  const inspection: XiaomiPackageInspection = {
    filename: 'fixture.tgz',
    entries: [],
    scripts: [],
    antiRollback: null,
    totalUncompressedBytes: 0,
    inspectedAt: new Date(0).toISOString()
  }
  const unusedDirectory = {} as never

  it('builds an OPAL physical plan with md1img_b and oem cdms without write calls', async () => {
    const plan = parsedPlan('opal', [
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
    ])
    const transport = new MockFastbootTransport()
    transport.variables.set('product', 'opal')
    transport.variables.set('slot-count', '2')
    const service = new PhysicalFastbootDryRunService(undefined, new FixtureExtractor())
    const result = await service.run(
      transport,
      new File([], 'opal.tgz'),
      inspection,
      plan,
      unusedDirectory,
      {
        integrity: integrity(),
        sourceSafetyPassed: true,
        allowUnverifiedRomOverride: false,
        unverifiedRomOverrideAccepted: false,
        evidenceReusable: true,
        fileIdentityValid: true,
        inventoryValid: true,
        capabilities: { ...allCapabilities, physicalFlashingEnabled: false }
      }
    )
    expect(result.readiness.readyForDryRun).toBe(true)
    expect(result.resolvedPlan.operations.map((item) => item.operation.type)).toEqual([
      'flash',
      'flash',
      'fastboot-command'
    ])
    expect(result.resolvedPlan.operations[1]?.imageFilename).toBe('md1img.img')
    expect(transport.calls).toEqual(['connect'])
  })

  it('accepts the exact Cepheus product guard in the physical preflight model', async () => {
    const transport = new MockFastbootTransport()
    transport.variables.set('product', 'cepheus')
    const result = await new PhysicalFastbootDryRunService(undefined, new FixtureExtractor()).run(
      transport,
      new File([], 'cepheus.tgz'),
      inspection,
      parsedPlan('cepheus'),
      unusedDirectory,
      {
        integrity: integrity(),
        sourceSafetyPassed: true,
        allowUnverifiedRomOverride: false,
        unverifiedRomOverrideAccepted: false,
        evidenceReusable: true,
        fileIdentityValid: true,
        inventoryValid: true,
        capabilities: { ...allCapabilities, physicalFlashingEnabled: false }
      }
    )
    expect(result.readiness.device.productMatches).toBe(true)
    expect(result.readiness.plan.blockingIssues).toEqual([])
    expect(transport.calls).toEqual(['connect'])
  })

  it('revalidates device state and blocks execution when partition resolution changes', async () => {
    const transport = new MockFastbootTransport()
    transport.variables.set('product', 'opal')
    transport.variables.set('unlocked', 'yes')
    transport.variables.set('current-slot', 'a')
    transport.variables.set('has-slot:boot', 'yes')
    const plan = parsedPlan('opal')
    const service = new PhysicalFastbootDryRunService(undefined, new FixtureExtractor())
    const dryRun = await service.run(
      transport,
      new File([], 'opal.tgz'),
      inspection,
      plan,
      unusedDirectory,
      {
        integrity: integrity(),
        sourceSafetyPassed: true,
        allowUnverifiedRomOverride: false,
        unverifiedRomOverrideAccepted: false,
        evidenceReusable: true,
        fileIdentityValid: true,
        inventoryValid: true,
        capabilities: allCapabilities
      }
    )
    expect(dryRun.resolvedPlan.operations[0]?.partition?.transportPartition).toBe('boot_a')

    transport.variables.set('current-slot', 'b')
    const revalidated = await service.revalidateExecution(
      transport,
      plan,
      dryRun.resolvedPlan,
      dryRun.extracted.sources,
      dryRun.extracted.files,
      {
        integrity: integrity(),
        sourceSafetyPassed: true,
        allowUnverifiedRomOverride: false,
        unverifiedRomOverrideAccepted: false,
        evidenceReusable: true,
        fileIdentityValid: true,
        inventoryValid: true,
        capabilities: allCapabilities
      }
    )
    expect(revalidated.readiness.readyForExecution).toBe(false)
    expect(revalidated.readiness.plan.executionBlockingIssues).toContain(
      'ResolvedFlashPlan hash 已變更。'
    )
    expect(dryRun.resolvedPlan.operations[0]?.partition?.transportPartition).toBe('boot_a')
  })
})
