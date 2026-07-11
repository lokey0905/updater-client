import type { FlashProgress } from '@/core/transports/FastbootTransport'
import type { FastbootDeviceIdentity } from '@/core/transports/fastboot/FastbootDeviceIdentity'

import type { XiaomiFlashOperation, XiaomiFlashPlanMode } from '../flash-plan/types'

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
  | 'flashing'
  | 'waiting-reconnect'
  | 'awaiting-lock-confirmation'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type XiaomiPreflightIssueCode =
  | 'plan-not-executable'
  | 'missing-files'
  | 'md5-not-verified'
  | 'missing-product-assertion'
  | 'product-mismatch'
  | 'bootloader-locked'
  | 'bootloader-state-unknown'
  | 'unsupported-slot'
  | 'unverified-write-semantics'

export interface XiaomiPreflightIssue {
  code: XiaomiPreflightIssueCode
  message: string
}

export interface XiaomiPreflightResult {
  passed: boolean
  identity: FastbootDeviceIdentity
  issues: XiaomiPreflightIssue[]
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
