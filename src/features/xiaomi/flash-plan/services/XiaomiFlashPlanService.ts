import type { XiaomiPackageInspection, XiaomiPackageScript } from '../../package/types'
import { XiaomiBatchParser } from '../parsers/XiaomiBatchParser'
import { XiaomiShellParser } from '../parsers/XiaomiShellParser'
import type {
  ParsedXiaomiFlashScript,
  ScriptSemanticDiff,
  ScriptSemanticDiffWarning,
  ScriptParseIssue,
  XiaomiFlashOperation,
  XiaomiFlashPlan,
  XiaomiFlashPlanMode,
  XiaomiScriptIssue,
  XiaomiScriptPolicyMode,
  XiaomiVendorCommandWarning
} from '../types'
import { createScriptSemanticDiff, emptyScriptSemanticDiff } from './scriptSemanticDiff'

const MODE_SCRIPTS: Record<XiaomiFlashPlanMode, { batch: string; shell: string }> = {
  'clean-all': { batch: 'flash_all.bat', shell: 'flash_all.sh' },
  'save-user-data': {
    batch: 'flash_all_except_storage.bat',
    shell: 'flash_all_except_storage.sh'
  },
  'clean-all-and-lock': {
    batch: 'flash_all_lock.bat',
    shell: 'flash_all_lock.sh'
  }
}

const CRITICAL_PARTITIONS =
  /^(?:boot|init_boot|vendor_boot|vbmeta(?:_system|_vendor)?|abl|xbl|tz|hyp|devcfg|cmnlib|keymaster)(?:_[ab])?$/i

function parseScript(
  script: XiaomiPackageScript,
  policyMode: XiaomiScriptPolicyMode,
  inspection: XiaomiPackageInspection
): ParsedXiaomiFlashScript {
  const options = {
    policyMode,
    antiRollbackVersion: inspection.antiRollback?.packageVersion ?? null
  }
  return script.basename.endsWith('.bat')
    ? new XiaomiBatchParser().parse(script.path, script.content, options)
    : new XiaomiShellParser().parse(script.path, script.content, options)
}

function flattenOperations(operations: XiaomiFlashOperation[]): XiaomiFlashOperation[] {
  return operations.flatMap((operation) =>
    operation.type === 'conditional'
      ? [operation, ...flattenOperations(operation.then), ...flattenOperations(operation.else)]
      : [operation]
  )
}

function archiveContainsReference(
  inspection: XiaomiPackageInspection,
  sourceScript: string,
  reference: string
): boolean {
  const scriptDirectory = sourceScript.includes('/')
    ? sourceScript.slice(0, sourceScript.lastIndexOf('/'))
    : ''
  const expectedPath = scriptDirectory ? `${scriptDirectory}/${reference}` : reference
  return inspection.entries.some(
    (entry) => entry.type === 'file' && (entry.path === expectedPath || entry.path === reference)
  )
}

function calculateEffects(operations: XiaomiFlashOperation[]): XiaomiFlashPlan['effects'] {
  const flattened = flattenOperations(operations)
  const partitions = flattened.flatMap((operation) =>
    'partition' in operation ? [operation.partition] : []
  )
  return {
    wipesUserdata:
      flattened.some((operation) => operation.type === 'wipe') ||
      flattened.some(
        (operation) =>
          (operation.type === 'erase' ||
            operation.type === 'format' ||
            operation.type === 'flash') &&
          operation.partition.toLowerCase() === 'userdata'
      ),
    wipesMetadata: flattened.some(
      (operation) =>
        (operation.type === 'erase' || operation.type === 'format' || operation.type === 'flash') &&
        operation.partition.toLowerCase() === 'metadata'
    ),
    locksBootloader: flattened.some(
      (operation) =>
        operation.type === 'lock-bootloader' ||
        (operation.type === 'oem' && operation.command === 'lock')
    ),
    changesSlot: flattened.some((operation) => operation.type === 'set-active'),
    requiresFastbootd: flattened.some(
      (operation) => operation.type === 'reboot' && operation.target === 'fastboot'
    ),
    flashesCriticalPartitions: partitions.some((partition) => CRITICAL_PARTITIONS.test(partition)),
    containsVendorCommands: flattened.some((operation) => operation.type === 'oem')
  }
}

function legacyIssue(issue: XiaomiScriptIssue): ScriptParseIssue {
  return {
    lineNumber: issue.sourceLineStart,
    line: issue.rawLines.join('\n'),
    reason: issue.reason
  }
}

function operationSourceRange(entry: ScriptSemanticDiffWarning['batch']): {
  start: number
  end: number
} {
  if (!entry) return { start: 0, end: 0 }
  const operation = entry.operation
  if (operation.type === 'oem') {
    return { start: operation.sourceLine, end: operation.sourceLine }
  }
  if ('sourceScript' in operation && 'sourceLineStart' in operation) {
    return { start: operation.sourceLineStart, end: operation.sourceLineEnd }
  }
  if ('source' in operation && operation.source) {
    return {
      start: operation.source.sourceLineStart,
      end: operation.source.sourceLineEnd
    }
  }
  return { start: entry.index + 1, end: entry.index + 1 }
}

function semanticDifferenceIssues(
  batch: ParsedXiaomiFlashScript,
  shell: ParsedXiaomiFlashScript,
  diff: ScriptSemanticDiff
): XiaomiScriptIssue[] {
  if (!diff.hasDifferences) return []
  const summary: XiaomiScriptIssue = {
    classification: 'script-semantic-difference',
    sourceScript: `${batch.sourceScript} <> ${shell.sourceScript}`,
    sourceLineStart: 0,
    sourceLineEnd: 0,
    rawLines: [batch.sourceScript, shell.sourceScript],
    severity: diff.severity === 'none' ? 'warning' : diff.severity,
    blocking: false,
    reason: `BAT／SH 共有 ${diff.warnings.length} 筆語義差異；execution plan 固定使用 canonical BAT。`,
    blockType: 'bat-shell-semantic-summary'
  }
  const entries = diff.warnings.map((warning) => {
    const sourceEntry = warning.batch ?? warning.shell
    const range = operationSourceRange(sourceEntry)
    return {
      classification: 'script-semantic-difference' as const,
      semanticClassification: warning.classification,
      sourceScript: sourceEntry
        ? warning.batch
          ? batch.sourceScript
          : shell.sourceScript
        : `${batch.sourceScript} <> ${shell.sourceScript}`,
      sourceLineStart: range.start,
      sourceLineEnd: range.end,
      rawLines: [
        ...(warning.batch ? [`BAT #${warning.batch.index + 1}: ${warning.batch.key}`] : []),
        ...(warning.shell ? [`SH #${warning.shell.index + 1}: ${warning.shell.key}`] : [])
      ],
      severity: warning.severity,
      blocking: false,
      reason: warning.reason,
      blockType: warning.classification
    }
  })
  return [summary, ...entries]
}

function shellReviewIssues(shell: ParsedXiaomiFlashScript): XiaomiScriptIssue[] {
  return shell.issues
    .filter(
      (issue) =>
        issue.blocking &&
        issue.classification !== 'opaque-fastboot-vendor' &&
        !issue.blockType?.startsWith('oem-') &&
        issue.blockType !== 'xiaomi-oem-cdms'
    )
    .map((issue) => ({
      ...issue,
      classification: 'script-semantic-difference' as const,
      semanticClassification: 'conflicting-operation' as const,
      severity: 'high' as const,
      blocking: false,
      reason: `SH 人工審查：${issue.reason}`,
      blockType: `shell-review:${issue.blockType ?? issue.classification}`
    }))
}

function createVendorCommandWarnings(
  script: ParsedXiaomiFlashScript
): XiaomiVendorCommandWarning[] {
  return script.operations.flatMap((operation) => {
    if (operation.type !== 'oem') return []
    const policyIssue = script.issues.find(
      (issue) =>
        issue.sourceLineStart === operation.sourceLine &&
        (issue.classification === 'opaque-fastboot-vendor' ||
          issue.blockType?.startsWith('oem-') ||
          issue.blockType === 'xiaomi-oem-cdms')
    )
    if (!policyIssue) return []
    return [
      {
        operationKey: ['vendor-command', 'oem', operation.command, ...operation.args].join(':'),
        command: operation.command,
        args: [...operation.args],
        rawCommand: operation.rawCommand,
        sourceScript: operation.sourceScript,
        sourceLine: operation.sourceLine,
        severity: 'high' as const,
        blocking: policyIssue.blocking,
        requiresConfirmation: operation.command === 'cdms' && !policyIssue.blocking,
        reason: policyIssue.reason
      }
    ]
  })
}

function isVendorPolicyIssue(issue: XiaomiScriptIssue): boolean {
  return (
    issue.classification === 'opaque-fastboot-vendor' ||
    Boolean(issue.blockType?.startsWith('oem-')) ||
    issue.blockType === 'xiaomi-oem-cdms'
  )
}

export class XiaomiFlashPlanService {
  private readonly policyMode: XiaomiScriptPolicyMode

  constructor(policyMode: XiaomiScriptPolicyMode = 'strict') {
    this.policyMode = policyMode
  }

  createPlans(
    inspection: XiaomiPackageInspection,
    options: { catalogCodename?: string | null } = {}
  ): XiaomiFlashPlan[] {
    return (Object.keys(MODE_SCRIPTS) as XiaomiFlashPlanMode[]).flatMap((mode) => {
      const names = MODE_SCRIPTS[mode]
      const batchScript = inspection.scripts.find((script) => script.basename === names.batch)
      const shellScript = inspection.scripts.find((script) => script.basename === names.shell)
      if (!batchScript && !shellScript) return []

      const batch = batchScript ? parseScript(batchScript, this.policyMode, inspection) : null
      const shell = shellScript ? parseScript(shellScript, this.policyMode, inspection) : null
      const canonical = batch ?? shell
      if (!canonical) return []

      const shellDiff =
        batch && shell
          ? createScriptSemanticDiff(batch.operations, shell.operations)
          : emptyScriptSemanticDiff()
      const vendorCommandWarnings = createVendorCommandWarnings(canonical)
      const issues = [
        ...canonical.issues.filter((issue) => !isVendorPolicyIssue(issue)),
        ...(batch && shell ? shellReviewIssues(shell) : []),
        ...(batch && shell ? semanticDifferenceIssues(batch, shell, shellDiff) : [])
      ]
      if (!batch) {
        issues.push({
          classification: 'unsupported-batch-command',
          sourceScript: canonical.sourceScript,
          sourceLineStart: 0,
          sourceLineEnd: 0,
          rawLines: [canonical.sourceScript],
          severity: 'blocking',
          blocking: true,
          reason: '缺少 canonical flash_all*.bat；SH 只能用於差異檢視，不能成為執行來源。'
        })
      }
      if (this.policyMode === 'miflash-compatibility' && mode === 'clean-all-and-lock') {
        issues.push({
          classification: 'unsupported-batch-command',
          sourceScript: canonical.sourceScript,
          sourceLineStart: 0,
          sourceLineEnd: 0,
          rawLines: [canonical.sourceScript],
          severity: 'blocking',
          blocking: true,
          reason: 'MiFlash 相容模式的 clean-all-and-lock 在完整實體刷寫驗證前維持停用。'
        })
      }

      const referencedFiles = [...new Set(canonical.referencedFiles)]
      const missingFiles = referencedFiles.filter(
        (reference) => !archiveContainsReference(inspection, canonical.sourceScript, reference)
      )
      const expectedProducts = [...new Set(canonical.expectedProducts)]
      if (expectedProducts.length === 0) {
        issues.push({
          classification: 'unsupported-batch-command',
          sourceScript: canonical.sourceScript,
          sourceLineStart: 0,
          sourceLineEnd: 0,
          rawLines: [canonical.sourceScript],
          severity: 'blocking',
          blocking: true,
          reason: 'canonical 腳本未提供可驗證的 product assertion。'
        })
      } else if (
        options.catalogCodename &&
        !expectedProducts.includes(options.catalogCodename.trim().toLowerCase())
      ) {
        issues.push({
          classification: 'unsupported-batch-command',
          sourceScript: canonical.sourceScript,
          sourceLineStart: 0,
          sourceLineEnd: 0,
          rawLines: [options.catalogCodename],
          severity: 'blocking',
          blocking: true,
          reason: `Archive codename ${options.catalogCodename} 與 BAT product assertion 不一致。`
        })
      }
      const blockingIssues = issues.filter((issue) => issue.blocking)
      const blockingVendorWarnings = vendorCommandWarnings.filter((warning) => warning.blocking)
      const executable =
        blockingIssues.length === 0 &&
        blockingVendorWarnings.length === 0 &&
        missingFiles.length === 0

      return [
        {
          mode,
          policyMode: this.policyMode,
          canonicalScript: batch?.sourceScript ?? null,
          sourceScript: canonical.sourceScript,
          shellScript: batch ? (shell?.sourceScript ?? null) : null,
          operations: canonical.operations,
          referencedFiles,
          missingFiles,
          issues,
          vendorCommandWarnings,
          unsupportedLines: [
            ...blockingIssues.map(legacyIssue),
            ...blockingVendorWarnings.map((warning) => ({
              lineNumber: warning.sourceLine,
              line: warning.rawCommand,
              reason: warning.reason
            }))
          ],
          ignoredLines: canonical.ignoredLines,
          expectedProducts,
          shellDiff,
          effects: calculateEffects(canonical.operations),
          executable,
          compatibilityCandidate:
            this.policyMode === 'miflash-compatibility' && Boolean(batch) && executable
        }
      ]
    })
  }
}
