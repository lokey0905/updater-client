import type { RomIntegrityStatus } from '@/core/download/RomIntegrity'
import type { RomArchiveIntegrityEvidence } from '@/core/download/RomIntegrityEvidenceService'
import type { FlashProgress, PhysicalFastbootTransport } from '@/core/transports/FastbootTransport'

import type {
  XiaomiFlashPlan,
  XiaomiFlashPlanMode,
  XiaomiResolvedFlashOperation
} from '../flash-plan/types'
import type { XiaomiPackageInspection } from '../package/types'
import type { XiaomiPreflightResult } from './types'

export interface PhysicalFastbootCapabilities {
  physicalFlashingEnabled: boolean
  destructiveOperationsEnabled: boolean
  bootloaderStateChangesEnabled: boolean
  modeTransitionsEnabled: boolean
}

export type PhysicalFastbootWarningCode =
  | 'unverified-rom'
  | 'destructive-operation'
  | 'bootloader-state-change'
  | 'mode-transition'
  | 'opaque-vendor-command'
  | 'critical-partition'
  | 'runtime-capability-disabled'

export interface PhysicalFastbootWarning {
  code: PhysicalFastbootWarningCode
  message: string
  operationIndex?: number
}

export interface PhysicalFastbootReadinessReport {
  readyForDryRun: boolean
  readyForExecution: boolean
  archive: {
    integrityVerified: boolean
    integrityStatus: RomIntegrityStatus
    evidenceReusable: boolean
    fileIdentityValid: boolean
    inventoryValid: boolean
    missingImages: string[]
  }
  plan: {
    parsedPlanHash: string
    resolvedPlanHash: string | null
    canonicalScript: string
    operationCount: number
    unresolvedConditionals: number
    blockingIssues: string[]
    executionBlockingIssues: string[]
  }
  device: {
    connected: boolean
    product: string | null
    productMatches: boolean
    unlocked: boolean | null
    currentSlot: string | null
    isUserspace: boolean | null
    anti: string | null
    crc: string | null
  }
  capabilities: PhysicalFastbootCapabilities
  warnings: PhysicalFastbootWarning[]
}

export interface ResolvedFastbootPartition {
  scriptPartition: string
  transportPartition: string
  slot: 'a' | 'b' | null
  resolution: 'literal' | 'current-slot' | 'explicit-slot' | 'all-slots'
}

export interface PhysicalResolvedFlashOperation {
  index: number
  operation: XiaomiResolvedFlashOperation
  partition: ResolvedFastbootPartition | null
  imageSize: number | null
  imageFilename: string | null
}

export interface PhysicalResolvedFastbootPlan {
  canonicalScript: string
  parsedPlanHash: string
  baseResolvedPlanHash: string
  planHash: string
  operations: readonly PhysicalResolvedFlashOperation[]
  totalImageBytes: number
  createdAt: string
}

export type PhysicalFlashSessionState =
  | 'idle'
  | 'connecting'
  | 'preflight'
  | 'resolving-plan'
  | 'extracting-images'
  | 'ready-for-confirmation'
  | 'flashing'
  | 'reconnecting'
  | 'cancel-requested'
  | 'completed'
  | 'stopped'
  | 'failed'

export interface PhysicalFlashOperationLog {
  index: number
  type: string
  partition?: string
  imageFilename?: string
  literalCommand?: string
  startedAt: string
  completedAt?: string
  durationMs?: number
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped-after-stop'
  errorCategory?: string
  sourceScript: string
  sourceLine: number
}

export interface PhysicalExecutionConfirmations {
  planHash: string
  primaryConfirmed: boolean
  destructiveConfirmed: boolean
  bootloaderStateChangeConfirmed: boolean
  modeTransitionConfirmed: boolean
  vendorCommandsConfirmed: boolean
}

export type PhysicalValidationExecutionScope =
  | { type: 'full-plan' }
  | { type: 'before-bootloader-state-change' }
  | { type: 'bootloader-state-change-phase' }
  | { type: 'stop-before'; operationIndex: number }
  | { type: 'single-operation'; operationIndex: number }

export interface PhysicalFastbootSessionInput {
  rom: {
    codename: string
    version: string
    filename: string
    expectedMd5: string | null
  }
  archive: {
    file: File
    fileToken: string
    integrityEvidence: RomArchiveIntegrityEvidence
    inspection: XiaomiPackageInspection
  }
  plan: {
    mode: XiaomiFlashPlanMode
    parsedPlan: XiaomiFlashPlan
    canonicalScript: string
  }
  transport: PhysicalFastbootTransport
  capabilities: PhysicalFastbootCapabilities
}

export type PhysicalDryRunUiState =
  | 'idle'
  | 'validating-file'
  | 'reading-device'
  | 'resolving-conditionals'
  | 'extracting-images'
  | 'resolving-partitions'
  | 'freezing-plan'
  | 'ready'
  | 'blocked'
  | 'failed'

export interface PhysicalFastbootConnectionSummary {
  connected: boolean
  product: string | null
  mode: 'bootloader-fastboot' | 'fastbootd' | 'unknown'
  bootloaderState: 'unlocked' | 'locked' | 'unknown'
}

export interface PhysicalFastbootConfirmation {
  planHash: string
  fileToken: string
  confirmedAt: number
  generalConfirmed: boolean
  destructiveConfirmed: boolean
  bootloaderStateConfirmed: boolean
  modeTransitionConfirmed: boolean
  vendorCommandsConfirmed: boolean
}

export interface PhysicalFastbootConfirmationInput {
  generalConfirmed: boolean
  destructiveConfirmed: boolean
  bootloaderStateConfirmed: boolean
  modeTransitionConfirmed: boolean
  vendorCommandsConfirmed: boolean
}

export interface PhysicalFastbootDryRunUiResult {
  preflight: XiaomiPreflightResult
  resolvedPlan: PhysicalResolvedFastbootPlan
  readiness: PhysicalFastbootReadinessReport
}

export type PhysicalFastbootUiEvent =
  | { type: 'state-change'; state: PhysicalFlashSessionState }
  | { type: 'dry-run-state-change'; state: PhysicalDryRunUiState }
  | {
      type: 'operation-started'
      index: number
      operation: PhysicalResolvedFlashOperation
      sequenceIndex: number
      total: number
    }
  | {
      type: 'transfer-progress'
      index: number
      progress: FlashProgress
      transferredBytes: number
      totalBytes: number
    }
  | { type: 'operation-completed'; index: number; completed: number; total: number }
  | { type: 'operation-log'; entry: PhysicalFlashOperationLog }
  | { type: 'operation-failed'; index: number; category: string; message: string }
  | { type: 'reconnect-required'; target: 'bootloader' | 'fastboot' }
  | { type: 'completed' }
