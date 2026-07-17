import type {
  ConditionalOperation,
  ParsedXiaomiFlashScript,
  ScriptParseIssue,
  XiaomiFlashOperation,
  XiaomiOperationSource,
  XiaomiScriptIssue,
  XiaomiScriptPolicyMode
} from '../types'
import { parseXiaomiBatchDialect } from './parseXiaomiBatchDialect'

export type XiaomiScriptDialect = 'batch' | 'shell'

export interface ParseXiaomiScriptOptions {
  policyMode?: XiaomiScriptPolicyMode
  antiRollbackVersion?: number | null
}

interface ParseContext {
  sourceScript: string
  dialect: XiaomiScriptDialect
  operations: XiaomiFlashOperation[]
  referencedFiles: Set<string>
  expectedProducts: Set<string>
  issues: XiaomiScriptIssue[]
  ignoredLines: ScriptParseIssue[]
}

interface RecognizedBlock {
  startIndex: number
  endIndex: number
  operation: XiaomiFlashOperation | null
  issue: XiaomiScriptIssue
  referencedFiles: string[]
}

const PARTITION_PATTERN = /^[a-z0-9_-]+$/i
const PRODUCT_PATTERN = /^[a-z0-9_-]+$/i

export function normalizeXiaomiArchivePath(rawPath: string): string | null {
  let path = rawPath.trim().replace(/^['"]|['"]$/g, '')
  path = path
    .replace(/^\$\{SCRIPT_PATH\}[\\/]?/i, '')
    .replace(/^`dirname\s+\$0`[\\/]?/i, '')
    .replace(/^\$\(dirname\s+\$0\)[\\/]?/i, '')
  path = path.replace(/^%~dp0[\\/]?/i, '').replace(/\\/g, '/')
  path = path.replace(/^\.\//, '')
  if (!path || path.startsWith('/') || /^[a-z]:\//i.test(path)) return null

  const segments = path.split('/').filter((segment) => segment && segment !== '.')
  if (
    segments.some(
      (segment) => segment === '..' || /^[a-z]:$/i.test(segment) || /[\0-\x1f]/.test(segment)
    )
  ) {
    return null
  }
  return segments.join('/') || null
}

function tokenize(line: string): string[] | null {
  const tokens: string[] = []
  let token = ''
  let quote: '"' | "'" | null = null

  for (const character of line) {
    if (quote) {
      if (character === quote) quote = null
      else token += character
      continue
    }
    if (character === '"' || character === "'") quote = character
    else if (/\s/.test(character)) {
      if (token) {
        tokens.push(token)
        token = ''
      }
    } else token += character
  }
  if (quote) return null
  if (token) tokens.push(token)
  return tokens
}

function source(
  sourceScript: string,
  sourceLineStart: number,
  sourceLineEnd = sourceLineStart
): XiaomiOperationSource {
  return { sourceScript, sourceLineStart, sourceLineEnd }
}

function addBlockingIssue(
  context: ParseContext,
  lineNumber: number,
  line: string,
  reason: string,
  classification: XiaomiScriptIssue['classification'] = 'unsupported-batch-command'
): void {
  context.issues.push({
    classification,
    sourceScript: context.sourceScript,
    sourceLineStart: lineNumber,
    sourceLineEnd: lineNumber,
    rawLines: [line],
    severity: 'blocking',
    blocking: true,
    reason
  })
}

function recordIgnored(
  context: ParseContext,
  lineNumber: number,
  line: string,
  reason: string
): void {
  context.ignoredLines.push({ lineNumber, line, reason })
}

function getProductsFromAssertion(line: string): string[] {
  const products = new Set<string>()
  const pattern = /\^?product:\s*\*?\s*([a-z0-9_-]+)/gi
  for (const match of line.matchAll(pattern)) {
    if (match[1] && PRODUCT_PATTERN.test(match[1])) products.add(match[1].toLowerCase())
  }
  const simpleFilter = /\b(?:findstr|grep)\s+["']([a-z0-9_-]+)["']/gi
  for (const match of line.matchAll(simpleFilter)) {
    if (match[1] && PRODUCT_PATTERN.test(match[1])) products.add(match[1].toLowerCase())
  }
  return [...products]
}

function stripSafeFailureGuard(
  line: string,
  dialect: XiaomiScriptDialect,
  hasSafeShellErrorHandler: boolean
): { command: string; guard: string | null } | null {
  const operator = /\|\||&&/.exec(line)
  if (!operator?.index) return { command: line, guard: null }

  const command = line.slice(0, operator.index).trim()
  const guard = line.slice(operator.index).replace(/^(?:\|\||&&)\s*/, '')
  const guardSegments = guard.split(/\|\||&&/).map((segment) => segment.trim())
  const allowed = guardSegments.every((segment) => {
    const normalized = segment.replace(/^[@(\s]+/, '').toLowerCase()
    return (
      normalized.startsWith('echo ') ||
      normalized === 'echo' ||
      normalized.startsWith('exit ') ||
      normalized === 'exit' ||
      (dialect === 'batch' && normalized.startsWith('exit /b')) ||
      (dialect === 'shell' &&
        hasSafeShellErrorHandler &&
        (normalized === 'handle_error' || normalized.startsWith('handle_error ')))
    )
  })
  return allowed ? { command, guard } : null
}

function hasSafeShellErrorHandler(content: string): boolean {
  return /handle_error\s*\(\)\s*\{\s*echo\s+\$@\s*;?\s*exit\s+2\s*;?\s*\}/m.test(content)
}

function isSafeFailureCheck(line: string, dialect: XiaomiScriptDialect): boolean {
  if (dialect === 'shell') {
    return /^if\s+\[\s*\$\?\s+-ne\s+0\s*\]\s*;\s*then\s+echo\s+["'][^"']*["']\s*;\s*exit\s+1\s*;\s*fi\s*;?$/i.test(
      line
    )
  }
  return /^if\s+(?:errorlevel\s+1|%errorlevel%\s+neq\s+0)\s+(?:@?echo\s+[^&]+\s+&&\s+)?exit\s+\/b\s+1\s*$/i.test(
    line
  )
}

function normalizeCommandName(value: string): string {
  return value.replace(/^.*[\\/]/, '').toLowerCase()
}

function normalizeSlot(value: string): 'a' | 'b' | 'other' {
  if (value === 'a' || value === 'b') return value
  return 'other'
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

function findAntiRollbackBlock(
  sourceScript: string,
  lines: string[],
  dialect: XiaomiScriptDialect,
  antiRollbackVersion: number | null
): RecognizedBlock | null {
  const startIndex = lines.findIndex((line) => /anti_version\.txt/i.test(line))
  const getvarIndex = lines.findIndex(
    (line, index) => index >= startIndex && /\bgetvar\s+anti\b/i.test(line)
  )
  const comparisonIndex = lines.findIndex(
    (line, index) =>
      index >= getvarIndex &&
      (dialect === 'batch'
        ? /%version%\s+GTR\s+%CURRENT_ANTI_VER%/i.test(line)
        : /\$ver\s+-gt\s+\$CURRENT_ANTI_VER/i.test(line))
  )
  const endIndex = lines.findIndex(
    (line, index) =>
      index >= comparisonIndex &&
      (dialect === 'batch'
        ? /Antirollback check error/i.test(line)
        : /Current device antirollback version is greater/i.test(line) && /exit\s+1/i.test(line))
  )
  const hasEmptyAsZero =
    lines.some((line) => /CURRENT_ANTI_VER.*(?:=0|set\s+CURRENT_ANTI_VER=0)/i.test(line)) &&
    lines.some((line) => /(?:version|ver).*(?:=0|set\s+version=0)/i.test(line))

  if (
    startIndex < 0 ||
    getvarIndex < startIndex ||
    comparisonIndex < getvarIndex ||
    endIndex < comparisonIndex ||
    !hasEmptyAsZero
  ) {
    return null
  }
  const blocking = antiRollbackVersion === null
  return {
    startIndex,
    endIndex,
    operation:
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
          },
    issue: recognizedIssue(
      sourceScript,
      lines,
      startIndex,
      endIndex,
      'anti-rollback',
      blocking
        ? '已辨識 Xiaomi anti-rollback 模板，但 TGZ 缺少合法的 images/anti_version.txt。'
        : `已建模 Xiaomi anti-rollback 檢查（package anti=${antiRollbackVersion}）。`,
      blocking
    ),
    referencedFiles: []
  }
}

function parseFlashCommand(
  sourceScript: string,
  rawLine: string,
  lineNumber: number,
  dialect: XiaomiScriptDialect,
  hasSafeHandler: boolean
): Extract<XiaomiFlashOperation, { type: 'flash' }> | null {
  const normalizedLine =
    dialect === 'shell' ? rawLine.trim().replace(/`dirname\s+\$0`/g, '.') : rawLine.trim()
  const guarded = stripSafeFailureGuard(normalizedLine, dialect, hasSafeHandler)
  if (!guarded) return null
  const tokens = tokenize(guarded.command)
  if (!tokens || normalizeCommandName(tokens[0] ?? '') !== 'fastboot') return null
  const args = tokens.slice(1).filter((token) => !['%*', '$*', '$@', '"$@"'].includes(token))
  if (args[0]?.toLowerCase() !== 'flash' || args.length !== 3) return null
  const partition = args[1]
  const archivePath = args[2] ? normalizeXiaomiArchivePath(args[2]) : null
  if (!partition || !PARTITION_PATTERN.test(partition) || !archivePath) return null
  return {
    type: 'flash',
    partition,
    archivePath,
    source: source(sourceScript, lineNumber)
  }
}

function findCrcConditionalBlock(
  sourceScript: string,
  lines: string[],
  dialect: XiaomiScriptDialect,
  hasSafeHandler: boolean
): RecognizedBlock | null {
  const startIndex = lines.findIndex((line) => /\bgetvar\s+crc\b/i.test(line))
  if (startIndex < 0) return null
  const endIndex = lines.findIndex(
    (line, index) =>
      index > startIndex &&
      (dialect === 'batch' ? /^\s*\)\s*$/.test(line) : /^\s*fi\s*$/.test(line))
  )
  if (endIndex < 0) return null
  const rawBlock = lines.slice(startIndex, endIndex + 1)
  const conditionMatches =
    dialect === 'batch'
      ? /findstr[^\n]*\^crc:\s*1/i.test(lines[startIndex] ?? '') &&
        /if\s+%errorlevel%\s+equ\s+0/i.test(lines[startIndex] ?? '')
      : /grep\s+["']\^crc:\s*1["']/i.test(lines[startIndex] ?? '') &&
        rawBlock.some((line) => /if\s+\[\s*\$\?\s+-eq\s+0\s*\]/i.test(line))
  const flashes = rawBlock.flatMap((line, offset) => {
    const parsed = parseFlashCommand(
      sourceScript,
      line,
      startIndex + offset + 1,
      dialect,
      hasSafeHandler
    )
    return parsed ? [parsed] : []
  })
  const exactPartitions = flashes.map((operation) => operation.partition).join(',')
  if (!conditionMatches || exactPartitions !== 'crclist,sparsecrclist') return null

  const operation: ConditionalOperation = {
    type: 'conditional',
    condition: {
      type: 'fastboot-variable-equals',
      variable: 'crc',
      expectedValue: '1',
      missingValuePolicy: 'condition-false'
    },
    then: flashes,
    else: [],
    ...source(sourceScript, startIndex + 1, endIndex + 1)
  }
  return {
    startIndex,
    endIndex,
    operation,
    issue: recognizedIssue(
      sourceScript,
      lines,
      startIndex,
      endIndex,
      'crc-conditional-flash',
      '已建模 Xiaomi CRC 條件式 crclist／sparsecrclist 刷入。'
    ),
    referencedFiles: flashes.map((operation) => operation.archivePath)
  }
}

function getRecognizedBlocks(
  sourceScript: string,
  lines: string[],
  dialect: XiaomiScriptDialect,
  options: ParseXiaomiScriptOptions,
  hasSafeHandler: boolean
): Map<number, RecognizedBlock> {
  const blocks = [
    findAntiRollbackBlock(sourceScript, lines, dialect, options.antiRollbackVersion ?? null),
    findCrcConditionalBlock(sourceScript, lines, dialect, hasSafeHandler)
  ].filter((block): block is RecognizedBlock => block !== null)
  return new Map(blocks.map((block) => [block.startIndex, block]))
}

export function parseXiaomiScriptLines(
  sourceScript: string,
  content: string,
  dialect: XiaomiScriptDialect,
  options: ParseXiaomiScriptOptions = {}
): ParsedXiaomiFlashScript {
  if (dialect === 'batch') return parseXiaomiBatchDialect(sourceScript, content, options)

  const context: ParseContext = {
    sourceScript,
    dialect,
    operations: [],
    referencedFiles: new Set(),
    expectedProducts: new Set(),
    issues: [],
    ignoredLines: []
  }
  const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/)
  const safeShellErrorHandler = dialect === 'shell' && hasSafeShellErrorHandler(content)
  const recognizedBlocks = getRecognizedBlocks(
    sourceScript,
    lines,
    dialect,
    options,
    safeShellErrorHandler
  )
  let insideSafeShellErrorHandler = false

  for (let index = 0; index < lines.length; index += 1) {
    const originalLine = lines[index] ?? ''
    const lineNumber = index + 1
    const line = originalLine.trim()
    if (!line) continue

    const block = recognizedBlocks.get(index)
    if (block) {
      context.issues.push(block.issue)
      if (block.operation) context.operations.push(block.operation)
      block.referencedFiles.forEach((path) => context.referencedFiles.add(path))
      index = block.endIndex
      continue
    }

    if (dialect === 'shell' && safeShellErrorHandler) {
      if (/^handle_error\s*\(\)\s*\{$/.test(line)) {
        insideSafeShellErrorHandler = true
        context.issues.push({
          classification: 'verified-no-op',
          sourceScript,
          sourceLineStart: lineNumber,
          sourceLineEnd: lineNumber + 3,
          rawLines: lines.slice(index, index + 4),
          severity: 'info',
          blocking: false,
          reason: '已驗證的失敗即停止 helper。',
          blockType: 'failure-handler'
        })
        recordIgnored(context, lineNumber, originalLine, '已驗證的失敗即停止 helper')
        continue
      }
      if (insideSafeShellErrorHandler) {
        recordIgnored(context, lineNumber, originalLine, '已驗證的失敗即停止 helper')
        if (line === '}') insideSafeShellErrorHandler = false
        continue
      }
    }

    const isComment = line.startsWith('#')
    const isIgnored =
      isComment ||
      /^@?echo(?:\s|$)/i.test(line) ||
      /^(?:pause|set(?:\s|$)|exit\s+\/b(?:\s|$))/i.test(line) ||
      (dialect === 'shell' &&
        (/^(?:set\s+-[a-z]+|exit(?:\s|$))/i.test(line) ||
          /^SCRIPT_PATH=\$\(dirname\s+\$0\)$/.test(line))) ||
      isSafeFailureCheck(line, dialect)
    if (isIgnored) {
      recordIgnored(context, lineNumber, originalLine, isComment ? '註解' : '非刷寫控制行')
      continue
    }

    if (/\bfastboot(?:\.exe)?\b/i.test(line) && /\bgetvar\s+product\b/i.test(line)) {
      const fastbootCommands = line.match(/\bfastboot(?:\.exe)?\b/gi) ?? []
      if (fastbootCommands.length !== 1) {
        addBlockingIssue(
          context,
          lineNumber,
          originalLine,
          'product assertion 含有額外 Fastboot 命令',
          'unknown-fastboot-command'
        )
        continue
      }
      const products = getProductsFromAssertion(line)
      if (products.length === 0) {
        addBlockingIssue(
          context,
          lineNumber,
          originalLine,
          '無法從 product assertion 判斷允許的裝置'
        )
      } else {
        products.forEach((product) => context.expectedProducts.add(product))
        context.operations.push({
          type: 'assert-product',
          allowedProducts: products,
          source: source(sourceScript, lineNumber)
        })
      }
      continue
    }

    if (/(^|[^|])\|([^|]|$)/.test(line)) {
      addBlockingIssue(context, lineNumber, originalLine, '不支援的 pipeline 或條件控制')
      continue
    }

    const normalizedLine = dialect === 'shell' ? line.replace(/`dirname\s+\$0`/g, '.') : line
    const guarded = stripSafeFailureGuard(normalizedLine, dialect, safeShellErrorHandler)
    if (!guarded) {
      addBlockingIssue(context, lineNumber, originalLine, '不支援的條件或複合命令')
      continue
    }
    if (guarded.guard) {
      recordIgnored(context, lineNumber, guarded.guard, '已辨識的失敗停止 guard')
    }

    const tokens = tokenize(guarded.command)
    if (!tokens || tokens.length === 0) {
      addBlockingIssue(context, lineNumber, originalLine, '引號或 token 格式不正確')
      continue
    }
    const commandName = normalizeCommandName(tokens[0] ?? '')
    if (commandName !== 'fastboot' && commandName !== 'fastboot.exe') {
      addBlockingIssue(context, lineNumber, originalLine, '未知 BAT／shell 命令')
      continue
    }

    const args = tokens.slice(1).filter((token) => !['%*', '$*', '$@', '"$@"'].includes(token))
    const verb = args[0]?.toLowerCase()
    if (!verb) {
      addBlockingIssue(context, lineNumber, originalLine, 'fastboot 缺少操作')
      continue
    }
    if (verb === 'getvar') {
      recordIgnored(context, lineNumber, originalLine, '唯讀 fastboot getvar')
      continue
    }

    const operationSource = source(sourceScript, lineNumber)
    if (verb === 'flash') {
      const partition = args[1]
      const archivePath = args[2] ? normalizeXiaomiArchivePath(args[2]) : null
      if (!partition || !PARTITION_PATTERN.test(partition) || !archivePath || args.length !== 3) {
        addBlockingIssue(
          context,
          lineNumber,
          originalLine,
          'fastboot flash 參數不安全或不完整',
          'unknown-fastboot-command'
        )
        continue
      }
      context.operations.push({ type: 'flash', partition, archivePath, source: operationSource })
      context.referencedFiles.add(archivePath)
      continue
    }
    if (verb === 'erase' || verb === 'format') {
      const partition = args[1]
      if (!partition || !PARTITION_PATTERN.test(partition) || args.length !== 2) {
        addBlockingIssue(context, lineNumber, originalLine, `fastboot ${verb} 參數不安全或不完整`)
        continue
      }
      context.operations.push({ type: verb, partition, source: operationSource })
      continue
    }
    if (verb === '-w' && args.length === 1) {
      context.operations.push({ type: 'wipe', source: operationSource })
      continue
    }
    if (verb === 'set_active' || verb === 'set-active') {
      const slot = args[1]
      if (!slot || args.length !== 2) {
        addBlockingIssue(context, lineNumber, originalLine, 'fastboot set_active 缺少 slot')
        continue
      }
      context.operations.push({
        type: 'set-active',
        slot: normalizeSlot(slot),
        source: operationSource
      })
      continue
    }
    if (verb === 'reboot') {
      const target = args[1]?.toLowerCase()
      if (args.length > 2 || (target && !['bootloader', 'fastboot'].includes(target))) {
        addBlockingIssue(context, lineNumber, originalLine, 'fastboot reboot target 不受支援')
        continue
      }
      context.operations.push({
        type: 'reboot',
        target: target === 'bootloader' || target === 'fastboot' ? target : 'system',
        source: operationSource
      })
      continue
    }
    if (verb === 'flashing' && args[1]?.toLowerCase() === 'lock' && args.length === 2) {
      context.operations.push({
        type: 'lock-bootloader',
        command: args.join(' ').toLowerCase(),
        source: operationSource
      })
      continue
    }
    if (verb === 'oem') {
      const command = args[1]?.toLowerCase()
      const commandArgs = args.slice(2)
      if (
        !command ||
        !/^[a-z0-9._:+-]+$/i.test(command) ||
        commandArgs.some((argument) => !/^[a-z0-9._:+-]+$/i.test(argument))
      ) {
        addBlockingIssue(context, lineNumber, originalLine, 'OEM 指令含有動態或不安全參數。')
        continue
      }
      const risk =
        command === 'device-info'
          ? ('read-only' as const)
          : command === 'cdms'
            ? ('vendor-state-change' as const)
            : command === 'lock'
              ? ('bootloader-lock' as const)
              : command === 'unlock' || command === 'unlock-go'
                ? ('bootloader-unlock' as const)
                : command === 'edl'
                  ? ('mode-transition' as const)
                  : ('opaque-vendor' as const)
      context.operations.push({
        type: 'fastboot-command',
        namespace: 'oem',
        command,
        args: Object.freeze(commandArgs),
        rawCommand: ['oem', command, ...commandArgs].join(' '),
        risk,
        sourceScript,
        sourceLine: lineNumber
      })
      context.issues.push({
        classification: 'opaque-fastboot-vendor',
        sourceScript,
        sourceLineStart: lineNumber,
        sourceLineEnd: lineNumber,
        rawLines: [originalLine],
        severity: 'high',
        blocking: false,
        reason: `SH 中的 literal OEM 指令已解析為 ${risk} 裝置操作。`,
        blockType: `oem-${command}`
      })
      continue
    }
    if (verb === 'flashing') {
      const command = args[1]?.toLowerCase()
      const commandArgs = args.slice(2)
      if (!command || commandArgs.some((argument) => !/^[a-z0-9._:+-]+$/i.test(argument))) {
        addBlockingIssue(context, lineNumber, originalLine, 'flashing 指令含有動態參數。')
        continue
      }
      const risk = command.includes('unlock') ? 'bootloader-unlock' : 'opaque-vendor'
      context.operations.push({
        type: 'fastboot-command',
        namespace: 'flashing',
        command,
        args: Object.freeze(commandArgs),
        rawCommand: ['flashing', command, ...commandArgs].join(' '),
        risk,
        sourceScript,
        sourceLine: lineNumber
      })
      continue
    }
    addBlockingIssue(
      context,
      lineNumber,
      originalLine,
      `不支援的 fastboot 操作：${verb}`,
      'unknown-fastboot-command'
    )
  }

  const blockingIssues = context.issues.filter((item) => item.blocking)
  return {
    sourceScript,
    operations: context.operations,
    referencedFiles: [...context.referencedFiles],
    expectedProducts: [...context.expectedProducts],
    issues: context.issues,
    unsupportedLines: blockingIssues.map((item) => ({
      lineNumber: item.sourceLineStart,
      line: item.rawLines.join('\n'),
      reason: item.reason
    })),
    ignoredLines: context.ignoredLines
  }
}
