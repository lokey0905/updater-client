import type { XiaomiPackageInspection, XiaomiPackageScript } from '../../package/types'
import { XiaomiBatchParser } from '../parsers/XiaomiBatchParser'
import { XiaomiShellParser } from '../parsers/XiaomiShellParser'
import type {
  ParsedXiaomiFlashScript,
  ScriptParseIssue,
  XiaomiFlashOperation,
  XiaomiFlashPlan,
  XiaomiFlashPlanMode
} from '../types'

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

function parseScript(script: XiaomiPackageScript): ParsedXiaomiFlashScript {
  return script.basename.endsWith('.bat')
    ? new XiaomiBatchParser().parse(script.path, script.content)
    : new XiaomiShellParser().parse(script.path, script.content)
}

function operationsMatch(first: XiaomiFlashOperation[], second: XiaomiFlashOperation[]): boolean {
  return JSON.stringify(first) === JSON.stringify(second)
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
  const partitions = operations.flatMap((operation) =>
    'partition' in operation ? [operation.partition] : []
  )
  return {
    wipesUserdata:
      operations.some((operation) => operation.type === 'wipe') ||
      operations.some(
        (operation) =>
          (operation.type === 'erase' || operation.type === 'format') &&
          operation.partition.toLowerCase() === 'userdata'
      ),
    wipesMetadata: operations.some(
      (operation) =>
        (operation.type === 'erase' || operation.type === 'format') &&
        operation.partition.toLowerCase() === 'metadata'
    ),
    locksBootloader: operations.some((operation) => operation.type === 'lock-bootloader'),
    changesSlot: operations.some((operation) => operation.type === 'set-active'),
    requiresFastbootd: operations.some(
      (operation) => operation.type === 'reboot' && operation.target === 'fastboot'
    ),
    flashesCriticalPartitions: partitions.some((partition) => CRITICAL_PARTITIONS.test(partition))
  }
}

function mismatchIssue(batch: string, shell: string): ScriptParseIssue {
  return {
    lineNumber: 0,
    line: `${batch} <> ${shell}`,
    reason: 'Windows 與 Linux 腳本內容不一致'
  }
}

export class XiaomiFlashPlanService {
  createPlans(inspection: XiaomiPackageInspection): XiaomiFlashPlan[] {
    return (Object.keys(MODE_SCRIPTS) as XiaomiFlashPlanMode[]).flatMap((mode) => {
      const names = MODE_SCRIPTS[mode]
      const batchScript = inspection.scripts.find((script) => script.basename === names.batch)
      const shellScript = inspection.scripts.find((script) => script.basename === names.shell)
      if (!batchScript && !shellScript) return []

      const batch = batchScript ? parseScript(batchScript) : null
      const shell = shellScript ? parseScript(shellScript) : null
      const primary = batch ?? shell
      if (!primary) return []

      const unsupportedLines = [
        ...primary.unsupportedLines,
        ...(batch && shell
          ? primary === batch
            ? shell.unsupportedLines
            : batch.unsupportedLines
          : []),
        ...(batch && shell && !operationsMatch(batch.operations, shell.operations)
          ? [mismatchIssue(batch.sourceScript, shell.sourceScript)]
          : [])
      ]
      const referencedFiles = [...new Set(primary.referencedFiles)]
      const missingFiles = referencedFiles.filter(
        (reference) => !archiveContainsReference(inspection, primary.sourceScript, reference)
      )
      const expectedProducts = [...new Set(primary.expectedProducts)]
      if (expectedProducts.length === 0) {
        unsupportedLines.push({
          lineNumber: 0,
          line: primary.sourceScript,
          reason: '腳本未提供可驗證的 product assertion'
        })
      }

      return [
        {
          mode,
          sourceScript: primary.sourceScript,
          operations: primary.operations,
          referencedFiles,
          missingFiles,
          unsupportedLines,
          ignoredLines: primary.ignoredLines,
          expectedProducts,
          effects: calculateEffects(primary.operations),
          executable: unsupportedLines.length === 0 && missingFiles.length === 0
        }
      ]
    })
  }
}
