import type { FlashProgress } from '@/core/transports/FastbootTransport'
import type { FastbootDeviceIdentity } from '@/core/transports/fastboot/FastbootDeviceIdentity'
import type { RomIntegrityEvidence, RomIntegrityStatus } from '@/core/download/RomIntegrity'

import type {
  ResolvedXiaomiFlashPlan,
  XiaomiFlashOperation,
  XiaomiFlashPlan,
  XiaomiFlashPlanMode
} from '../flash-plan/types'

export type XiaomiFlashSessionState =
  | 'idle'
  | 'rom-selected'
  | 'details-loading'
  | 'ready-to-download'
  | 'downloading'
  | 'downloaded'
  | 'inspecting'
  | 'plan-selection'
  | 'plan-ready'
  | 'extracting'
  | 'awaiting-device'
  | 'preflight'
  | 'awaiting-unverified-rom-authorization'
  | 'flashing'
  | 'waiting-reconnect'
  | 'awaiting-lock-confirmation'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type FlashPolicyHardBlockCode =
  | 'plan-not-executable'
  | 'missing-files'
  | 'checksum-mismatch'
  | 'integrity-not-calculated'
  | 'unverified-rom-override-disabled'
  | 'file-size-unverified'
  | 'unsafe-source'
  | 'tgz-safety-failed'
  | 'missing-product-assertion'
  | 'product-mismatch'
  | 'bootloader-locked'
  | 'bootloader-state-unknown'
  | 'anti-rollback-failure'
  | 'unsupported-slot'
  | 'unverified-rom-lock-forbidden'

export interface FlashPolicyReason {
  code: FlashPolicyHardBlockCode
  message: string
}

export interface RomFlashPolicyContext {
  integrity: RomIntegrityEvidence
  plan: XiaomiFlashPlan
  missingExtractedFiles: string[]
  tgzSafetyPassed: boolean
  sourceSafetyPassed: boolean
  productMatches: boolean
  bootloaderState: 'unlocked' | 'locked' | 'unknown'
  antiRollbackPolicyPassed: boolean
  allowUnverifiedRomOverride: boolean
  unverifiedRomOverrideAccepted: boolean
}

export interface FlashPolicyDecision {
  allowed: boolean
  hardBlockReasons: FlashPolicyReason[]
  overrideRequired: boolean
  warnings: string[]
  lockAllowed: boolean
}

export type XiaomiPreflightIssueCode = FlashPolicyHardBlockCode

export interface XiaomiPreflightIssue {
  code: XiaomiPreflightIssueCode
  message: string
}

export interface XiaomiPreflightResult {
  passed: boolean
  identity: FastbootDeviceIdentity
  issues: XiaomiPreflightIssue[]
  policy: FlashPolicyDecision
  policyContext: RomFlashPolicyContext
  resolvedPlan: ResolvedXiaomiFlashPlan | null
}

export interface XiaomiFastbootDeviceSnapshot {
  identity: FastbootDeviceIdentity
  productMatches: boolean
  bootloaderState: 'unlocked' | 'locked' | 'unknown'
  antiRollbackPolicyPassed: boolean
  resolvedPlan: ResolvedXiaomiFlashPlan | null
  resolutionErrorCode:
    | 'product-mismatch'
    | 'anti-rollback-failure'
    | 'unresolved-conditional'
    | 'plan-not-executable'
    | null
}

export interface UnverifiedRomAcknowledgements {
  understandsNoTrustedChecksum: boolean
  understandsLocalHashesAreNotOfficial: boolean
  acceptsDeviceRiskAndNoRelock: boolean
}

export interface XiaomiFlashIntegrityLogMetadata {
  integrityStatus: RomIntegrityStatus
  calculatedMd5: string | null
  calculatedSha256: string | null
  checksumReferenceSource: string | null
  unverifiedRomOverrideAccepted: boolean
  acknowledgementTimestamp: string | null
  selectedMode: XiaomiFlashPlanMode | null
}

export type XiaomiFlashLogStatus = 'started' | 'success' | 'failed' | 'cancelled'

export interface XiaomiFlashLogEntry {
  timestamp: string
  operationIndex: number
  operationType: XiaomiFlashOperation['type']
  partition: string | null
  status: XiaomiFlashLogStatus
  durationMs: number | null
  errorCategory: string | null
  message: string | null
  sourceScript: string | null
  sourceLine: number | null
}

export interface XiaomiFlashExecutionProgress {
  completedOperations: number
  totalOperations: number
  currentOperationIndex: number | null
  currentOperation: XiaomiFlashOperation | null
  partitionProgress: FlashProgress | null
  startedAt: string | null
  elapsedMs: number
}

export interface XiaomiFlashSessionSummary {
  codename: string
  mode: XiaomiFlashPlanMode
  product: string | null
}
