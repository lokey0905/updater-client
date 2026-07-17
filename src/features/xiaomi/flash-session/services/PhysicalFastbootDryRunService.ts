import type { PhysicalFastbootTransport } from '@/core/transports/FastbootTransport'
import type { RomIntegrityEvidence } from '@/core/download/RomIntegrity'

import type { XiaomiFlashPlan } from '../../flash-plan/types'
import type {
  XiaomiExtractionDirectoryHandle,
  XiaomiImageExtractionProgress,
  XiaomiImageExtractionResult
} from '../../package/services/XiaomiImageExtractor'
import { XiaomiImageExtractor } from '../../package/services/XiaomiImageExtractor'
import type { FlashImageSource } from '../../package/services/FlashImageSource'
import type { XiaomiPackageInspection } from '../../package/types'
import type {
  PhysicalFastbootCapabilities,
  PhysicalFastbootReadinessReport,
  PhysicalFlashSessionState,
  PhysicalResolvedFastbootPlan
} from '../physicalTypes'
import type { XiaomiPreflightResult } from '../types'
import { calculateParsedPlanHash, FastbootPartitionResolver } from './FastbootPartitionResolver'
import { PhysicalFastbootReadinessService } from './PhysicalFastbootReadinessService'
import { XiaomiFastbootPreflightService } from './XiaomiFastbootPreflightService'

export const UNVERIFIED_ROM_AUTHORIZATION_REQUIRED = '未驗證 ROM 尚未完成人工授權。'

export interface PhysicalFastbootDryRunResult {
  preflight: XiaomiPreflightResult
  extracted: XiaomiImageExtractionResult
  resolvedPlan: PhysicalResolvedFastbootPlan
  readiness: PhysicalFastbootReadinessReport
}

export interface PhysicalFastbootExecutionRevalidationResult {
  preflight: XiaomiPreflightResult
  readiness: PhysicalFastbootReadinessReport
}

export interface PhysicalFastbootExecutionRevalidationOptions {
  integrity: RomIntegrityEvidence
  sourceSafetyPassed: boolean
  allowUnverifiedRomOverride: boolean
  unverifiedRomOverrideAccepted: boolean
  evidenceReusable: boolean
  fileIdentityValid: boolean
  inventoryValid: boolean
  capabilities: PhysicalFastbootCapabilities
}

export interface PhysicalFastbootDryRunOptions {
  integrity: RomIntegrityEvidence
  sourceSafetyPassed: boolean
  allowUnverifiedRomOverride: boolean
  unverifiedRomOverrideAccepted: boolean
  evidenceReusable: boolean
  fileIdentityValid: boolean
  inventoryValid: boolean
  capabilities: PhysicalFastbootCapabilities
  signal?: AbortSignal
  onState?: (state: PhysicalFlashSessionState) => void
  onExtractionProgress?: (progress: XiaomiImageExtractionProgress) => void
}

export class PhysicalFastbootDryRunError extends Error {
  readonly readiness: PhysicalFastbootReadinessReport | null

  constructor(message: string, readiness: PhysicalFastbootReadinessReport | null = null) {
    super(message)
    this.name = 'PhysicalFastbootDryRunError'
    this.readiness = readiness
  }
}

export class PhysicalFastbootDryRunService {
  private readonly preflightService: XiaomiFastbootPreflightService
  private readonly extractor: XiaomiImageExtractor
  private readonly partitionResolver: FastbootPartitionResolver
  private readonly readinessService: PhysicalFastbootReadinessService

  constructor(
    preflightService = new XiaomiFastbootPreflightService(),
    extractor = new XiaomiImageExtractor(),
    partitionResolver = new FastbootPartitionResolver(),
    readinessService = new PhysicalFastbootReadinessService()
  ) {
    this.preflightService = preflightService
    this.extractor = extractor
    this.partitionResolver = partitionResolver
    this.readinessService = readinessService
  }

  async run(
    transport: PhysicalFastbootTransport,
    sourceFile: File,
    inspection: XiaomiPackageInspection,
    parsedPlan: XiaomiFlashPlan,
    directory: XiaomiExtractionDirectoryHandle,
    options: PhysicalFastbootDryRunOptions
  ): Promise<PhysicalFastbootDryRunResult> {
    const parsedPlanHash = calculateParsedPlanHash(parsedPlan)
    options.onState?.('connecting')
    if (!transport.isConnected()) await transport.connect()
    options.onState?.('preflight')
    const snapshot = await this.preflightService.inspectDevice(transport, parsedPlan)
    if (!snapshot.resolvedPlan) {
      throw new PhysicalFastbootDryRunError(
        `裝置預檢無法建立 ResolvedFlashPlan：${snapshot.resolutionErrorCode ?? 'unknown'}。`
      )
    }
    if (!snapshot.productMatches) {
      throw new PhysicalFastbootDryRunError('裝置 product 與 canonical BAT assertion 不符。')
    }

    options.onState?.('extracting-images')
    const extractionPlan: XiaomiFlashPlan = {
      ...parsedPlan,
      referencedFiles: [...snapshot.resolvedPlan.referencedFiles]
    }
    const extracted = await this.extractor.extract(
      sourceFile,
      inspection,
      extractionPlan,
      directory,
      {
        signal: options.signal,
        onProgress: options.onExtractionProgress
      }
    )

    try {
      options.onState?.('resolving-plan')
      const preflight = this.preflightService.evaluateSnapshot(
        parsedPlan,
        extracted.files,
        snapshot,
        {
          integrity: options.integrity,
          tgzSafetyPassed: options.inventoryValid,
          sourceSafetyPassed: options.sourceSafetyPassed,
          allowUnverifiedRomOverride: options.allowUnverifiedRomOverride,
          unverifiedRomOverrideAccepted: options.unverifiedRomOverrideAccepted
        }
      )
      const resolvedPlan = await this.partitionResolver.resolve(
        transport,
        snapshot.resolvedPlan,
        extracted.sources,
        { parsedPlanHash }
      )
      const readiness = this.readinessService.evaluate({
        integrity: options.integrity,
        evidenceReusable: options.evidenceReusable,
        fileIdentityValid: options.fileIdentityValid,
        inventoryValid: options.inventoryValid,
        parsedPlan,
        parsedPlanHash,
        resolvedPlan,
        imageSources: extracted.sources,
        identity: snapshot.identity,
        connected: transport.isConnected(),
        preflightBlockingIssues: preflight.issues.map((issue) => issue.message),
        preflightExecutionBlockingIssues: preflight.policy.allowed
          ? []
          : preflight.policy.overrideRequired && preflight.policy.hardBlockReasons.length === 0
            ? [UNVERIFIED_ROM_AUTHORIZATION_REQUIRED]
            : preflight.policy.hardBlockReasons.map((issue) => issue.message),
        capabilities: options.capabilities
      })
      options.onState?.('ready-for-confirmation')
      return { preflight, extracted, resolvedPlan, readiness }
    } catch (error: unknown) {
      await extracted.cleanup()
      throw error
    }
  }

  async revalidateExecution(
    transport: PhysicalFastbootTransport,
    parsedPlan: XiaomiFlashPlan,
    confirmedPlan: PhysicalResolvedFastbootPlan,
    imageSources: ReadonlyMap<string, FlashImageSource>,
    extractedFiles: ReadonlyMap<string, File>,
    options: PhysicalFastbootExecutionRevalidationOptions
  ): Promise<PhysicalFastbootExecutionRevalidationResult> {
    if (!transport.isConnected()) {
      throw new PhysicalFastbootDryRunError('Fastboot transport 已中斷。')
    }
    const parsedPlanHash = calculateParsedPlanHash(parsedPlan)
    const snapshot = await this.preflightService.inspectDevice(transport, parsedPlan)
    if (!snapshot.resolvedPlan) {
      throw new PhysicalFastbootDryRunError(
        `執行前無法重新建立 ResolvedFlashPlan（${snapshot.resolutionErrorCode ?? 'unknown'}）。`
      )
    }
    const preflight = this.preflightService.evaluateSnapshot(parsedPlan, extractedFiles, snapshot, {
      integrity: options.integrity,
      tgzSafetyPassed: options.inventoryValid,
      sourceSafetyPassed: options.sourceSafetyPassed,
      allowUnverifiedRomOverride: options.allowUnverifiedRomOverride,
      unverifiedRomOverrideAccepted: options.unverifiedRomOverrideAccepted
    })
    const recalculatedPlan = await this.partitionResolver.resolve(
      transport,
      snapshot.resolvedPlan,
      imageSources,
      { parsedPlanHash }
    )
    const planHashChanged =
      parsedPlanHash !== confirmedPlan.parsedPlanHash ||
      snapshot.resolvedPlan.resolutionHash !== confirmedPlan.baseResolvedPlanHash ||
      recalculatedPlan.planHash !== confirmedPlan.planHash
    const readiness = this.readinessService.evaluate({
      integrity: options.integrity,
      evidenceReusable: options.evidenceReusable,
      fileIdentityValid: options.fileIdentityValid,
      inventoryValid: options.inventoryValid,
      parsedPlan,
      parsedPlanHash,
      resolvedPlan: planHashChanged ? recalculatedPlan : confirmedPlan,
      imageSources,
      identity: snapshot.identity,
      connected: transport.isConnected(),
      preflightBlockingIssues: preflight.issues.map((issue) => issue.message),
      preflightExecutionBlockingIssues: [
        ...(preflight.policy.allowed
          ? []
          : preflight.policy.overrideRequired && preflight.policy.hardBlockReasons.length === 0
            ? [UNVERIFIED_ROM_AUTHORIZATION_REQUIRED]
            : preflight.policy.hardBlockReasons.map((issue) => issue.message)),
        ...(planHashChanged ? ['ResolvedFlashPlan hash 已變更。'] : [])
      ],
      capabilities: options.capabilities
    })
    return { preflight, readiness }
  }
}
