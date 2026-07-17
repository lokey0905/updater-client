import type {
  AssertAntiRollbackOperation,
  ConditionalOperation,
  XiaomiFlashOperation,
  XiaomiOperationSource,
  XiaomiScriptIssue
} from '../types'
import { extractLiteralXiaomiBatchOperation } from './XiaomiBatchOperationExtractor'

export interface RecognizedXiaomiBatchGuard {
  startIndex: number
  endIndex: number
  operation: XiaomiFlashOperation | null
  issue: XiaomiScriptIssue
  referencedFiles: string[]
  expectedProducts: string[]
}

const ANTI_TEMPLATE = [
  /^if\s+exist\s+%~dp0\\?images\\anti_version\.txt\s+\(for\s+\/f\s+"delims=="\s+%%([a-z])\s+in\s+\(%~dp0\\?images\\anti_version\.txt\)\s+do\s+\(set\s+CURRENT_ANTI_VER=%%\1\)\)$/i,
  /^if\s+\[%CURRENT_ANTI_VER%\]\s+EQU\s+\[\]\s+set\s+CURRENT_ANTI_VER=0$/i,
  /^for\s+\/f\s+"tokens=2\s+delims=:\s"\s+%%([a-z])\s+in\s+\('fastboot\s+%\*\s+getvar\s+anti\s+2\^>\^&1\s+\^\|\s+findstr\s+\/r\s+\/c:"anti:"'\)\s+do\s+\(set\s+version=%%\1\)$/i,
  /^if\s+\[%version%\]\s+EQU\s+\[\]\s+set\s+version=0$/i,
  /^set\s+anticheck="antirollback\s+check\s+pass"$/i,
  /^if\s+%version%\s+GTR\s+%CURRENT_ANTI_VER%\s+set\s+anticheck="Current\s+device\s+antirollback\s+version\s+is\s+greater\s+than\s+this\s+pa(?:ck|kc)age"$/i,
  /^echo\s+%anticheck%\s+\|\s+findstr\s+\/r\s+\/c:"pass"\s+\|\|\s+@?echo\s+"Antirollback\s+check\s+error"\s+&&\s+exit\s+\/B\s+1$/i
]

const PRODUCT_LITERAL_PATTERN = /^[a-z0-9._-]+$/i
const PRODUCT_GUARD_LINE =
  /^fastboot\s+%\*\s+getvar\s+product\s+2>&1\s+\|\s+findstr(?<findstrArgs>.*?)\s+\|\|\s+(?<failure>[^\r\n]+)$/i
const PRODUCT_FINDSTR_PATTERN = /^\^product:\s*\*\s*([a-z0-9._-]+)\$?$/i
const PRODUCT_SIMPLE_PATTERN = /^([a-z0-9._-]+)$/i

const CRC_ANCHOR =
  /^fastboot\s+%\*\s+getvar\s+crc\s+2>&1\s+\|\s+findstr\s+\/r\s+\/c:"\^crc:\s*1"\s+&&\s+if\s+%errorlevel%\s+equ\s+0\s+\($/i

function source(
  sourceScript: string,
  sourceLineStart: number,
  sourceLineEnd: number
): XiaomiOperationSource {
  return { sourceScript, sourceLineStart, sourceLineEnd }
}

function recognizedIssue(
  sourceScript: string,
  lines: string[],
  startIndex: number,
  endIndex: number,
  blockType: string,
  reason: string,
  blocking = false
): XiaomiScriptIssue {
  return {
    classification: 'recognized-control-block',
    sourceScript,
    sourceLineStart: startIndex + 1,
    sourceLineEnd: endIndex + 1,
    rawLines: lines.slice(startIndex, endIndex + 1),
    severity: blocking ? 'blocking' : 'info',
    blocking,
    reason,
    blockType
  }
}

function recognizeAntiRollback(
  sourceScript: string,
  lines: string[],
  antiRollbackVersion: number | null
): RecognizedXiaomiBatchGuard[] {
  const blocks: RecognizedXiaomiBatchGuard[] = []
  for (let startIndex = 0; startIndex < lines.length; startIndex += 1) {
    if (!ANTI_TEMPLATE[0]?.test(lines[startIndex]?.trim() ?? '')) continue
    const matches = ANTI_TEMPLATE.every((pattern, offset) =>
      pattern.test(lines[startIndex + offset]?.trim() ?? '')
    )
    if (!matches) continue
    const endIndex = startIndex + ANTI_TEMPLATE.length - 1
    const blocking = antiRollbackVersion === null
    const operation: AssertAntiRollbackOperation | null =
      antiRollbackVersion === null
        ? null
        : {
            type: 'assert-anti-rollback',
            packageVersion: antiRollbackVersion,
            packageVersionSource: 'images/anti_version.txt',
            deviceVariable: 'anti',
            comparison: 'device-lte-package',
            missingDeviceValuePolicy: 'empty-as-zero',
            ...source(sourceScript, startIndex + 1, endIndex + 1)
          }
    blocks.push({
      startIndex,
      endIndex,
      operation,
      issue: recognizedIssue(
        sourceScript,
        lines,
        startIndex,
        endIndex,
        'anti-rollback',
        blocking
          ? '已辨識 Xiaomi anti-rollback 模板，但 TGZ 沒有有效的 images/anti_version.txt。'
          : `已將完整 Xiaomi anti-rollback guard 轉為 preflight assertion（package anti=${antiRollbackVersion}）。`,
        blocking
      ),
      referencedFiles: [],
      expectedProducts: []
    })
  }
  return blocks
}

interface ParsedProductGuardLine {
  products: string[]
  failureEffect: 'echo-only' | 'exit'
}

function parseProductFindstrArguments(rawArguments: string): string[] | null {
  const argumentsText = rawArguments.trim()
  const commandPatterns = [...argumentsText.matchAll(/\/c:"([^"]*)"/gi)]
  const rawPatterns = commandPatterns.map((match) => match[1] ?? '')
  const remaining = argumentsText
    .replace(/\/c:"[^"]*"/gi, ' ')
    .replace(/\/r\b/gi, ' ')
    .trim()

  // Older Xiaomi templates use `findstr "opal"` without /c. Keep this exact literal form.
  if (rawPatterns.length === 0) {
    const simple = /^"([a-z0-9._-]+)"$/i.exec(remaining)
    if (!simple?.[1] || !PRODUCT_LITERAL_PATTERN.test(simple[1])) return null
    return [simple[1].toLowerCase()]
  }
  if (remaining) return null

  const products = new Set<string>()
  for (const pattern of rawPatterns) {
    const match = PRODUCT_FINDSTR_PATTERN.exec(pattern)
    const product = match?.[1]
    if (!product || !PRODUCT_SIMPLE_PATTERN.test(product)) return null
    products.add(product.toLowerCase())
  }
  return products.size > 0 ? [...products] : null
}

function parseProductGuardLine(rawLine: string): ParsedProductGuardLine | null {
  const match = PRODUCT_GUARD_LINE.exec(rawLine.trim())
  const findstrArguments = match?.groups?.findstrArgs
  const failure = match?.groups?.failure.trim()
  if (!findstrArguments || !failure) return null
  const products = parseProductFindstrArguments(findstrArguments)
  if (!products) return null

  const echoThenExit = /^@?echo\s+[^&|<>\r\n]+\s+&&\s+exit\s+\/B\s+1$/i.test(failure)
  const exitOnly = /^@?exit\s+\/B\s+1$/i.test(failure)
  if (echoThenExit || exitOnly) return { products, failureEffect: 'exit' }
  if (/^@?echo(?:\s+[^&|<>\r\n]+)?$/i.test(failure)) {
    return { products, failureEffect: 'echo-only' }
  }
  return null
}

function sameProducts(first: string[], second: string[]): boolean {
  return (
    first.length === second.length &&
    [...first].sort().every((product, index) => product === [...second].sort()[index])
  )
}

function recognizeProduct(sourceScript: string, lines: string[]): RecognizedXiaomiBatchGuard[] {
  const blocks: RecognizedXiaomiBatchGuard[] = []
  for (let index = 0; index < lines.length; index += 1) {
    const current = parseProductGuardLine(lines[index] ?? '')
    if (!current) continue

    let endIndex = index
    let products = current.products
    let blocking = false
    let reason: string
    if (current.failureEffect === 'echo-only') {
      const next = parseProductGuardLine(lines[index + 1] ?? '')
      if (!next || next.failureEffect !== 'exit') continue
      endIndex = index + 1
      if (!sameProducts(current.products, next.products)) {
        blocking = true
        products = []
        reason = '雙行 product guard 的允許 product 集合不一致。'
      } else {
        reason = `已將雙行 product guard 轉為 preflight assertion（${products.join('、')}）。`
      }
    } else {
      reason = `已將完整 product guard 轉為 preflight assertion（${products.join('、')}）。`
    }

    blocks.push({
      startIndex: index,
      endIndex,
      operation: blocking
        ? null
        : {
            type: 'assert-product',
            allowedProducts: products,
            source: source(sourceScript, index + 1, endIndex + 1)
          },
      issue: recognizedIssue(
        sourceScript,
        lines,
        index,
        endIndex,
        'product-assertion',
        reason,
        blocking
      ),
      referencedFiles: [],
      expectedProducts: products
    })
    index = endIndex
  }
  return blocks
}

function recognizeCrcConditional(
  sourceScript: string,
  lines: string[]
): RecognizedXiaomiBatchGuard[] {
  const blocks: RecognizedXiaomiBatchGuard[] = []
  for (let startIndex = 0; startIndex < lines.length; startIndex += 1) {
    if (!CRC_ANCHOR.test(lines[startIndex]?.trim() ?? '')) continue
    const endIndex = startIndex + 3
    if (lines[endIndex]?.trim() !== ')') continue
    const first = extractLiteralXiaomiBatchOperation(
      sourceScript,
      lines[startIndex + 1] ?? '',
      startIndex + 2
    )
    const second = extractLiteralXiaomiBatchOperation(
      sourceScript,
      lines[startIndex + 2] ?? '',
      startIndex + 3
    )
    if (
      first?.issues.some((item) => item.blocking) ||
      second?.issues.some((item) => item.blocking) ||
      first?.operation?.type !== 'flash' ||
      second?.operation?.type !== 'flash' ||
      first.operation.partition !== 'crclist' ||
      second.operation.partition !== 'sparsecrclist'
    ) {
      continue
    }
    const operation: ConditionalOperation = {
      type: 'conditional',
      condition: {
        type: 'fastboot-variable-equals',
        variable: 'crc',
        expectedValue: '1',
        missingValuePolicy: 'condition-false'
      },
      then: [first.operation, second.operation],
      else: [],
      ...source(sourceScript, startIndex + 1, endIndex + 1)
    }
    blocks.push({
      startIndex,
      endIndex,
      operation,
      issue: recognizedIssue(
        sourceScript,
        lines,
        startIndex,
        endIndex,
        'crc-conditional-flash',
        '已將完整 CRC guard 轉為 preflight-resolved conditional；其中 flash 不會無條件執行。'
      ),
      referencedFiles: [...first.referencedFiles, ...second.referencedFiles],
      expectedProducts: []
    })
  }
  return blocks
}

function overlaps(first: RecognizedXiaomiBatchGuard, second: RecognizedXiaomiBatchGuard): boolean {
  return first.startIndex <= second.endIndex && second.startIndex <= first.endIndex
}

export function recognizeXiaomiBatchGuards(
  sourceScript: string,
  lines: string[],
  antiRollbackVersion: number | null
): RecognizedXiaomiBatchGuard[] {
  const candidates = [
    ...recognizeProduct(sourceScript, lines),
    ...recognizeAntiRollback(sourceScript, lines, antiRollbackVersion),
    ...recognizeCrcConditional(sourceScript, lines)
  ].sort((first, second) => first.startIndex - second.startIndex)
  const accepted: RecognizedXiaomiBatchGuard[] = []
  for (const candidate of candidates) {
    if (!accepted.some((block) => overlaps(block, candidate))) accepted.push(candidate)
  }
  return accepted
}
