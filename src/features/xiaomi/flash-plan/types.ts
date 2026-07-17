export type XiaomiScriptPolicyMode = 'strict' | 'miflash-compatibility'

export interface XiaomiOperationSource {
  sourceScript: string
  sourceLineStart: number
  sourceLineEnd: number
}

export interface AssertAntiRollbackOperation extends XiaomiOperationSource {
  type: 'assert-anti-rollback'
  packageVersion: number
  packageVersionSource: 'images/anti_version.txt'
  deviceVariable: 'anti'
  comparison: 'device-lte-package'
  missingDeviceValuePolicy: 'empty-as-zero'
}

export type XiaomiFastbootCommandNamespace = 'oem' | 'flashing' | 'generic'

export type XiaomiFastbootCommandRisk =
  | 'read-only'
  | 'vendor-state-change'
  | 'bootloader-lock'
  | 'bootloader-unlock'
  | 'mode-transition'
  | 'opaque-vendor'

export interface XiaomiFastbootCommandOperation {
  type: 'fastboot-command'
  namespace: XiaomiFastbootCommandNamespace
  command: string
  args: readonly string[]
  rawCommand: string
  risk: XiaomiFastbootCommandRisk
  sourceScript: string
  sourceLine: number
}

export interface ConditionalOperation extends XiaomiOperationSource {
  type: 'conditional'
  condition: {
    type: 'fastboot-variable-equals'
    variable: 'crc'
    expectedValue: '1'
    missingValuePolicy: 'condition-false'
  }
  then: XiaomiFlashOperation[]
  else: XiaomiFlashOperation[]
}

export type XiaomiFlashOperation =
  | {
      type: 'assert-product'
      allowedProducts: string[]
      source?: XiaomiOperationSource
    }
  | AssertAntiRollbackOperation
  | ConditionalOperation
  | {
      type: 'flash'
      partition: string
      archivePath: string
      source?: XiaomiOperationSource
    }
  | {
      type: 'erase'
      partition: string
      source?: XiaomiOperationSource
    }
  | {
      type: 'format'
      partition: string
      source?: XiaomiOperationSource
    }
  | {
      type: 'wipe'
      source?: XiaomiOperationSource
    }
  | {
      type: 'set-active'
      slot: 'a' | 'b' | 'other'
      source?: XiaomiOperationSource
    }
  | {
      type: 'reboot'
      target: 'system' | 'bootloader' | 'fastboot'
      source?: XiaomiOperationSource
    }
  | {
      type: 'lock-bootloader'
      command: string
      source?: XiaomiOperationSource
    }
  | XiaomiFastbootCommandOperation

export type XiaomiResolvedFlashOperation = Exclude<
  XiaomiFlashOperation,
  AssertAntiRollbackOperation | ConditionalOperation | { type: 'assert-product' }
>

export type XiaomiScriptIssueClassification =
  | 'verified-no-op'
  | 'recognized-control-block'
  | 'opaque-fastboot-vendor'
  | 'unknown-fastboot-command'
  | 'unsupported-batch-command'
  | 'script-semantic-difference'

export type XiaomiBatchLineClassification =
  | 'device-operation'
  | 'recognized-device-guard'
  | 'host-no-op'
  | 'unsupported-host-execution'
  | 'unresolved-device-control-flow'

export interface XiaomiBatchLineResult {
  classification: XiaomiBatchLineClassification
  sourceScript: string
  sourceLineStart: number
  sourceLineEnd: number
  rawLines: string[]
  blocking: boolean
  reason: string
}

export type XiaomiScriptSemanticDiffClassification =
  | 'reordered-independent-flash'
  | 'only-in-batch'
  | 'only-in-shell'
  | 'conflicting-operation'
  | 'destructive-effect-difference'
  | 'assertion-difference'
  | 'conditional-difference'
  | 'lock-difference'

export interface XiaomiScriptIssue {
  classification: XiaomiScriptIssueClassification
  sourceScript: string
  sourceLineStart: number
  sourceLineEnd: number
  rawLines: string[]
  severity: 'info' | 'warning' | 'high' | 'blocking'
  blocking: boolean
  reason: string
  blockType?: string
  semanticClassification?: XiaomiScriptSemanticDiffClassification
}

export interface XiaomiVendorCommandWarning {
  operationKey: string
  command: string
  args: string[]
  rawCommand: string
  sourceScript: string
  sourceLine: number
  severity: 'warning' | 'high'
  blocking: boolean
  requiresConfirmation: boolean
  reason: string
}

/** @deprecated Transitional UI compatibility. Use XiaomiScriptIssue instead. */
export interface ScriptParseIssue {
  lineNumber: number
  line: string
  reason: string
}

export interface ParsedXiaomiFlashScript {
  sourceScript: string
  operations: XiaomiFlashOperation[]
  referencedFiles: string[]
  expectedProducts: string[]
  issues: XiaomiScriptIssue[]
  unsupportedLines: ScriptParseIssue[]
  ignoredLines: ScriptParseIssue[]
  lineClassifications?: XiaomiBatchLineResult[]
}

export interface OperationDiffEntry {
  key: string
  operation: XiaomiFlashOperation
  index: number
}

export interface ReorderedOperationDiff {
  key: string
  batchIndex: number
  shellIndex: number
}

export interface ConflictingOperationDiff {
  identity: string
  batch: OperationDiffEntry
  shell: OperationDiffEntry
}

export interface ScriptSemanticDiffWarning {
  classification: XiaomiScriptSemanticDiffClassification
  key: string
  severity: 'info' | 'warning' | 'high'
  blocking: false
  reason: string
  batch?: OperationDiffEntry
  shell?: OperationDiffEntry
}

export interface ScriptSemanticDiff {
  onlyInBatch: OperationDiffEntry[]
  onlyInShell: OperationDiffEntry[]
  reordered: ReorderedOperationDiff[]
  conflicting: ConflictingOperationDiff[]
  assertionDifferences: OperationDiffEntry[]
  conditionalDifferences: OperationDiffEntry[]
  warnings: ScriptSemanticDiffWarning[]
  hasDifferences: boolean
  severity: 'none' | 'warning' | 'high'
}

export type XiaomiFlashPlanMode = 'clean-all' | 'save-user-data' | 'clean-all-and-lock'

export interface XiaomiFlashPlan {
  mode: XiaomiFlashPlanMode
  policyMode: XiaomiScriptPolicyMode
  canonicalScript: string | null
  sourceScript: string
  shellScript: string | null
  operations: XiaomiFlashOperation[]
  referencedFiles: string[]
  missingFiles: string[]
  issues: XiaomiScriptIssue[]
  vendorCommandWarnings: XiaomiVendorCommandWarning[]
  unsupportedLines: ScriptParseIssue[]
  ignoredLines: ScriptParseIssue[]
  lineClassifications?: XiaomiBatchLineResult[]
  expectedProducts: string[]
  shellDiff: ScriptSemanticDiff
  effects: {
    wipesUserdata: boolean
    wipesMetadata: boolean
    locksBootloader: boolean
    changesSlot: boolean
    requiresFastbootd: boolean
    flashesCriticalPartitions: boolean
    containsVendorCommands: boolean
  }
  executable: boolean
  compatibilityCandidate: boolean
}

export interface ResolvedXiaomiFlashPlan {
  mode: XiaomiFlashPlanMode
  policyMode: XiaomiScriptPolicyMode
  canonicalScript: string
  operations: readonly XiaomiResolvedFlashOperation[]
  referencedFiles: readonly string[]
  expectedProducts: readonly string[]
  resolvedVariables: Readonly<Record<'product' | 'anti' | 'crc', string | null>>
  resolutionHash: string
  resolvedAt: string
}
