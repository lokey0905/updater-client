import type {
  ParsedXiaomiFlashScript,
  ScriptParseIssue,
  XiaomiBatchLineClassification,
  XiaomiBatchLineResult,
  XiaomiScriptIssue
} from '../types'
import type { ParseXiaomiScriptOptions } from './normalizeFlashOperation'
import { recognizeXiaomiBatchGuards } from './XiaomiBatchGuardRecognizer'
import { extractLiteralXiaomiBatchOperation } from './XiaomiBatchOperationExtractor'

const HOST_EXECUTION_PATTERN =
  /^(?:powershell(?:\.exe)?|cmd(?:\.exe)?\s+\/c|call\b|start\b|curl(?:\.exe)?\b|certutil(?:\.exe)?\b|copy\b|move\b|ren(?:ame)?\b|del(?:ete)?\b|python(?:3|\.exe)?\b|node(?:\.exe)?\b|java(?:\.exe)?\b|(?:ba)?sh\b|wscript(?:\.exe)?\b|cscript(?:\.exe)?\b|[a-z0-9_.-]+\.exe\b)/i
const DEVICE_COMMAND_PATTERN = /\b(?:fastboot|adb)(?:\.exe)?\b/i
const DEVICE_ARTIFACT_PATTERN =
  /(?:\.img|\.bin|\.elf|\.mbn|\.dat|\bcopy\b|\bmove\b|\bren\b|\bdel\b|[<>])/i

function isHostNoOp(line: string): boolean {
  const normalized = line.trim()
  if (!normalized) return true
  return (
    /^(?:rem(?:\s|$)|::)/i.test(normalized) ||
    /^@?echo(?:\s|$)/i.test(normalized) ||
    /^(?:pause|title(?:\s+.*)?|color(?:\s+.*)?)$/i.test(normalized) ||
    /^if\s+(?:errorlevel\s+1|%errorlevel%\s+neq\s+0)\s+(?:@?echo\s+[^&]+\s+&&\s+)?exit\s+\/B\s+1$/i.test(
      normalized
    )
  )
}

function lineResult(
  classification: XiaomiBatchLineClassification,
  sourceScript: string,
  lines: string[],
  startIndex: number,
  endIndex: number,
  blocking: boolean,
  reason: string
): XiaomiBatchLineResult {
  return {
    classification,
    sourceScript,
    sourceLineStart: startIndex + 1,
    sourceLineEnd: endIndex + 1,
    rawLines: lines.slice(startIndex, endIndex + 1),
    blocking,
    reason
  }
}

function parserIssue(result: XiaomiBatchLineResult): XiaomiScriptIssue {
  const hasDeviceCommand = result.rawLines.some((line) => DEVICE_COMMAND_PATTERN.test(line))
  return {
    classification: hasDeviceCommand ? 'unknown-fastboot-command' : 'unsupported-batch-command',
    sourceScript: result.sourceScript,
    sourceLineStart: result.sourceLineStart,
    sourceLineEnd: result.sourceLineEnd,
    rawLines: result.rawLines,
    severity: result.blocking ? 'blocking' : 'warning',
    blocking: result.blocking,
    reason: result.reason,
    blockType: result.classification
  }
}

function controlBlockEnd(lines: string[], startIndex: number): number {
  const first = lines[startIndex]?.trim() ?? ''
  if (!first.includes('(')) return startIndex
  let depth = 0
  for (let index = startIndex; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    depth += (line.match(/\(/g) ?? []).length
    depth -= (line.match(/\)/g) ?? []).length
    if (depth <= 0) return index
  }
  return lines.length - 1
}

function setVariableName(line: string): string | null {
  return /^set\s+"?([a-z_][a-z0-9_]*)=/i.exec(line.trim())?.[1]?.toLowerCase() ?? null
}

function variableAffectsDeviceOperation(
  lines: string[],
  startIndex: number,
  variable: string
): boolean {
  const reference = new RegExp(`%${variable}%`, 'i')
  return lines
    .slice(startIndex + 1)
    .some((line) => DEVICE_COMMAND_PATTERN.test(line) && reference.test(line))
}

function hasLaterDeviceOperation(lines: string[], startIndex: number): boolean {
  return lines.slice(startIndex + 1).some((line) => DEVICE_COMMAND_PATTERN.test(line))
}

function classifyUnconsumedLine(
  sourceScript: string,
  lines: string[],
  startIndex: number
): { result: XiaomiBatchLineResult; endIndex: number } {
  const rawLine = lines[startIndex] ?? ''
  const normalized = rawLine.trim()
  const variable = setVariableName(normalized)
  if (variable) {
    const blocking = variableAffectsDeviceOperation(lines, startIndex, variable)
    return {
      result: lineResult(
        blocking ? 'unresolved-device-control-flow' : 'host-no-op',
        sourceScript,
        lines,
        startIndex,
        startIndex,
        blocking,
        blocking
          ? `BAT 變數 ${variable} 會改變後續裝置指令，且尚未建模。`
          : `BAT 變數 ${variable} 未被任何裝置指令使用，已忽略。`
      ),
      endIndex: startIndex
    }
  }

  if (/^exit\s+\/B(?:\s+\d+)?$/i.test(normalized)) {
    const blocking = hasLaterDeviceOperation(lines, startIndex)
    return {
      result: lineResult(
        blocking ? 'unresolved-device-control-flow' : 'host-no-op',
        sourceScript,
        lines,
        startIndex,
        startIndex,
        blocking,
        blocking
          ? '未解析的提前 exit /B 會改變後續裝置操作，無法安全忽略。'
          : '位於裝置操作之後的 BAT exit /B 不需要加入裝置執行計畫。'
      ),
      endIndex: startIndex
    }
  }

  if (/^goto\b/i.test(normalized)) {
    const blocking = hasLaterDeviceOperation(lines, startIndex)
    return {
      result: lineResult(
        'unresolved-device-control-flow',
        sourceScript,
        lines,
        startIndex,
        startIndex,
        blocking,
        blocking
          ? '未解析的 goto 可能改變後續裝置操作，必須阻止。'
          : 'goto 位於所有裝置操作之後，只記錄警告且不執行。'
      ),
      endIndex: startIndex
    }
  }

  if (/^(?:if|for)\b/i.test(normalized)) {
    const endIndex = controlBlockEnd(lines, startIndex)
    const blockLines = lines.slice(startIndex, endIndex + 1)
    const blocking = blockLines.some(
      (line) => DEVICE_COMMAND_PATTERN.test(line) || DEVICE_ARTIFACT_PATTERN.test(line)
    )
    return {
      result: lineResult(
        'unresolved-device-control-flow',
        sourceScript,
        lines,
        startIndex,
        endIndex,
        blocking,
        blocking
          ? '未辨識的 BAT 控制流程會改變裝置操作，不能將其中指令無條件加入計畫。'
          : '此 BAT 控制流程不包含裝置操作，僅保留人工審查警告。'
      ),
      endIndex
    }
  }

  if (DEVICE_COMMAND_PATTERN.test(normalized)) {
    return {
      result: lineResult(
        'unresolved-device-control-flow',
        sourceScript,
        lines,
        startIndex,
        startIndex,
        true,
        '裝置指令仍含有動態參數、command chaining、redirection 或未解析語義。'
      ),
      endIndex: startIndex
    }
  }

  if (HOST_EXECUTION_PATTERN.test(normalized)) {
    const intrinsicallyUnbounded =
      /^(?:cmd(?:\.exe)?\s+\/c|call\b|start\b|powershell(?:\.exe)?\s+-(?:file|command|encodedcommand)\b)/i.test(
        normalized
      )
    const blocking = intrinsicallyUnbounded || DEVICE_ARTIFACT_PATTERN.test(normalized)
    return {
      result: lineResult(
        'unsupported-host-execution',
        sourceScript,
        lines,
        startIndex,
        startIndex,
        blocking,
        blocking
          ? '此主機命令可能產生必要映像、啟動外部腳本或隱藏裝置操作；瀏覽器不會執行。'
          : '此主機命令不影響已抽取的裝置操作，瀏覽器不執行並保留警告。'
      ),
      endIndex: startIndex
    }
  }

  const affectsDeviceArtifact = DEVICE_ARTIFACT_PATTERN.test(normalized)
  return {
    result: lineResult(
      'unsupported-host-execution',
      sourceScript,
      lines,
      startIndex,
      startIndex,
      affectsDeviceArtifact,
      affectsDeviceArtifact
        ? '未知主機行引用或修改刷寫產物，無法確認裝置操作仍等價，必須阻止。'
        : '未辨識的主機行不包含裝置操作，瀏覽器不執行並保留警告。'
    ),
    endIndex: startIndex
  }
}

export function parseXiaomiBatchDialect(
  sourceScript: string,
  content: string,
  options: ParseXiaomiScriptOptions = {}
): ParsedXiaomiFlashScript {
  const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/)
  const blocks = recognizeXiaomiBatchGuards(
    sourceScript,
    lines,
    options.antiRollbackVersion ?? null
  )
  const blockByStart = new Map(blocks.map((block) => [block.startIndex, block]))
  const consumed = new Set<number>()
  const operations: ParsedXiaomiFlashScript['operations'] = []
  const referencedFiles = new Set<string>()
  const expectedProducts = new Set<string>()
  const issues: XiaomiScriptIssue[] = []
  const ignoredLines: ScriptParseIssue[] = []
  const lineClassifications: XiaomiBatchLineResult[] = []

  for (const block of blocks) {
    for (let index = block.startIndex; index <= block.endIndex; index += 1) consumed.add(index)
  }

  for (let index = 0; index < lines.length; index += 1) {
    const block = blockByStart.get(index)
    if (block) {
      if (block.operation) operations.push(block.operation)
      block.referencedFiles.forEach((path) => referencedFiles.add(path))
      block.expectedProducts.forEach((product) => expectedProducts.add(product))
      issues.push(block.issue)
      lineClassifications.push(
        lineResult(
          'recognized-device-guard',
          sourceScript,
          lines,
          block.startIndex,
          block.endIndex,
          block.issue.blocking,
          block.issue.reason
        )
      )
      index = block.endIndex
      continue
    }
    if (consumed.has(index)) continue

    const rawLine = lines[index] ?? ''
    const lineNumber = index + 1
    if (isHostNoOp(rawLine)) {
      if (rawLine.trim()) {
        ignoredLines.push({ lineNumber, line: rawLine, reason: 'host-no-op' })
        lineClassifications.push(
          lineResult(
            'host-no-op',
            sourceScript,
            lines,
            index,
            index,
            false,
            '純顯示、註解或已知 failure-stop 行，瀏覽器不需執行。'
          )
        )
      }
      continue
    }

    const extraction = extractLiteralXiaomiBatchOperation(sourceScript, rawLine, lineNumber)
    if (extraction) {
      if (extraction.operation) operations.push(extraction.operation)
      extraction.referencedFiles.forEach((path) => referencedFiles.add(path))
      issues.push(...extraction.issues)
      lineClassifications.push(
        lineResult(
          'device-operation',
          sourceScript,
          lines,
          index,
          index,
          extraction.issues.some((issue) => issue.blocking),
          extraction.operation
            ? '已抽取 immutable literal Fastboot 裝置操作。'
            : 'Fastboot 行未能安全轉譯。'
        )
      )
      continue
    }

    const classified = classifyUnconsumedLine(sourceScript, lines, index)
    lineClassifications.push(classified.result)
    if (classified.result.classification === 'host-no-op') {
      ignoredLines.push({
        lineNumber,
        line: rawLine,
        reason: classified.result.reason
      })
    } else {
      issues.push(parserIssue(classified.result))
    }
    index = classified.endIndex
  }

  const blocking = issues.filter((issue) => issue.blocking)
  return {
    sourceScript,
    operations,
    referencedFiles: [...referencedFiles],
    expectedProducts: [...expectedProducts],
    issues,
    unsupportedLines: blocking.map((issue) => ({
      lineNumber: issue.sourceLineStart,
      line: issue.rawLines.join('\n'),
      reason: issue.reason
    })),
    ignoredLines,
    lineClassifications
  }
}
