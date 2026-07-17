import type { ParsedXiaomiFlashScript, ScriptParseIssue, XiaomiScriptIssue } from '../types'
import type { ParseXiaomiScriptOptions } from './normalizeFlashOperation'
import { recognizeXiaomiBatchGuards } from './XiaomiBatchGuardRecognizer'
import { extractLiteralXiaomiBatchOperation } from './XiaomiBatchOperationExtractor'

function isVerifiedNoOp(line: string): boolean {
  const normalized = line.trim()
  if (!normalized) return true
  return (
    /^(?:rem(?:\s|$)|::)/i.test(normalized) ||
    /^@?echo(?:\s|$)/i.test(normalized) ||
    /^(?:pause|exit\s+\/B(?:\s+\d+)?)$/i.test(normalized) ||
    /^set\s+"?[a-z_][a-z0-9_]*=[^&|<>]*"?$/i.test(normalized) ||
    /^if\s+(?:errorlevel\s+1|%errorlevel%\s+neq\s+0)\s+(?:@?echo\s+[^&]+\s+&&\s+)?exit\s+\/B\s+1$/i.test(
      normalized
    )
  )
}

function blockingIssue(
  sourceScript: string,
  lineNumber: number,
  rawLine: string
): XiaomiScriptIssue {
  const hasFastboot = /\bfastboot(?:\.exe)?\b/i.test(rawLine)
  return {
    classification: hasFastboot ? 'unknown-fastboot-command' : 'unsupported-batch-command',
    sourceScript,
    sourceLineStart: lineNumber,
    sourceLineEnd: lineNumber,
    rawLines: [rawLine],
    severity: 'blocking',
    blocking: true,
    reason: hasFastboot
      ? '此 Fastboot 行未被 literal operation parser 或完整 guard recognizer 消耗。'
      : '此 BAT 行未被已知 guard recognizer 或 verified-no-op 規則消耗。'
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
      index = block.endIndex
      continue
    }
    if (consumed.has(index)) continue

    const rawLine = lines[index] ?? ''
    const lineNumber = index + 1
    if (isVerifiedNoOp(rawLine)) {
      if (rawLine.trim()) {
        ignoredLines.push({ lineNumber, line: rawLine, reason: 'verified-no-op' })
      }
      continue
    }

    const extraction = extractLiteralXiaomiBatchOperation(sourceScript, rawLine, lineNumber)
    if (extraction) {
      if (extraction.operation) operations.push(extraction.operation)
      extraction.referencedFiles.forEach((path) => referencedFiles.add(path))
      issues.push(...extraction.issues)
      continue
    }
    issues.push(blockingIssue(sourceScript, lineNumber, rawLine))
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
    ignoredLines
  }
}
