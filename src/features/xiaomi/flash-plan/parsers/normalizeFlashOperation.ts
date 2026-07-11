import type { ParsedXiaomiFlashScript, ScriptParseIssue, XiaomiFlashOperation } from '../types'

export type XiaomiScriptDialect = 'batch' | 'shell'

interface ParseContext {
  sourceScript: string
  operations: XiaomiFlashOperation[]
  referencedFiles: Set<string>
  expectedProducts: Set<string>
  unsupportedLines: ScriptParseIssue[]
  ignoredLines: ScriptParseIssue[]
}

const PARTITION_PATTERN = /^[a-z0-9_-]+$/i
const PRODUCT_PATTERN = /^[a-z0-9_-]+$/i

export function normalizeXiaomiArchivePath(rawPath: string): string | null {
  let path = rawPath.trim().replace(/^['"]|['"]$/g, '')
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
    if (character === '"' || character === "'") {
      quote = character
    } else if (/\s/.test(character)) {
      if (token) {
        tokens.push(token)
        token = ''
      }
    } else {
      token += character
    }
  }
  if (quote) return null
  if (token) tokens.push(token)
  return tokens
}

function issue(context: ParseContext, lineNumber: number, line: string, reason: string): void {
  context.unsupportedLines.push({ lineNumber, line, reason })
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
  return [...products]
}

function stripSafeFailureGuard(
  line: string,
  dialect: XiaomiScriptDialect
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
      (dialect === 'batch' && normalized.startsWith('exit /b'))
    )
  })
  return allowed ? { command, guard } : null
}

function normalizeCommandName(value: string): string {
  return value.replace(/^.*[\\/]/, '').toLowerCase()
}

function normalizeSlot(value: string): 'a' | 'b' | 'other' {
  if (value === 'a' || value === 'b') return value
  return 'other'
}

export function parseXiaomiScriptLines(
  sourceScript: string,
  content: string,
  dialect: XiaomiScriptDialect
): ParsedXiaomiFlashScript {
  const context: ParseContext = {
    sourceScript,
    operations: [],
    referencedFiles: new Set(),
    expectedProducts: new Set(),
    unsupportedLines: [],
    ignoredLines: []
  }

  const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/)
  for (const [index, originalLine] of lines.entries()) {
    const lineNumber = index + 1
    const line = originalLine.trim()
    if (!line) continue
    const lower = line.toLowerCase()

    const isComment =
      dialect === 'batch'
        ? lower.startsWith('rem ') || lower === 'rem' || line.startsWith('::')
        : line.startsWith('#')
    const isIgnored =
      isComment ||
      /^@?echo(?:\s|$)/i.test(line) ||
      /^(?:pause|set(?:\s|$)|exit\s+\/b(?:\s|$))/i.test(line) ||
      (dialect === 'shell' && /^(?:set\s+-[a-z]+|exit(?:\s|$))/i.test(line))
    if (isIgnored) {
      recordIgnored(context, lineNumber, originalLine, isComment ? '註解' : '非刷寫控制行')
      continue
    }

    if (/\bfastboot(?:\.exe)?\b/i.test(line) && /\bgetvar\s+product\b/i.test(line)) {
      const fastbootCommands = line.match(/\bfastboot(?:\.exe)?\b/gi) ?? []
      if (fastbootCommands.length !== 1) {
        issue(context, lineNumber, originalLine, 'product assertion 含有額外 Fastboot 命令')
        continue
      }
      const products = getProductsFromAssertion(line)
      if (products.length === 0) {
        issue(context, lineNumber, originalLine, '無法從 product assertion 判斷允許的裝置')
      } else {
        products.forEach((product) => context.expectedProducts.add(product))
        context.operations.push({ type: 'assert-product', allowedProducts: products })
      }
      continue
    }

    if (/(^|[^|])\|([^|]|$)/.test(line)) {
      issue(context, lineNumber, originalLine, '不支援的 pipeline 或條件控制')
      continue
    }

    const guarded = stripSafeFailureGuard(line, dialect)
    if (!guarded) {
      issue(context, lineNumber, originalLine, '不支援的條件或複合命令')
      continue
    }
    if (guarded.guard) {
      recordIgnored(context, lineNumber, guarded.guard, '已辨識的失敗停止 guard')
    }

    const tokens = tokenize(guarded.command)
    if (!tokens || tokens.length === 0) {
      issue(context, lineNumber, originalLine, '引號或 token 格式不正確')
      continue
    }

    const commandName = normalizeCommandName(tokens[0] ?? '')
    if (commandName !== 'fastboot' && commandName !== 'fastboot.exe') {
      issue(context, lineNumber, originalLine, '未知命令')
      continue
    }

    const args = tokens.slice(1).filter((token) => !['%*', '$@', '"$@"'].includes(token))
    const verb = args[0]?.toLowerCase()
    if (!verb) {
      issue(context, lineNumber, originalLine, 'fastboot 缺少操作')
      continue
    }

    if (verb === 'getvar') {
      recordIgnored(context, lineNumber, originalLine, '唯讀 fastboot getvar')
      continue
    }

    if (verb === 'flash') {
      const partition = args[1]
      const archivePath = args[2] ? normalizeXiaomiArchivePath(args[2]) : null
      if (!partition || !PARTITION_PATTERN.test(partition) || !archivePath || args.length !== 3) {
        issue(context, lineNumber, originalLine, 'fastboot flash 參數不安全或不完整')
        continue
      }
      context.operations.push({ type: 'flash', partition, archivePath })
      context.referencedFiles.add(archivePath)
      continue
    }

    if (verb === 'erase' || verb === 'format') {
      const partition = args[1]
      if (!partition || !PARTITION_PATTERN.test(partition) || args.length !== 2) {
        issue(context, lineNumber, originalLine, `fastboot ${verb} 參數不安全或不完整`)
        continue
      }
      context.operations.push({ type: verb, partition })
      continue
    }

    if (verb === '-w' && args.length === 1) {
      context.operations.push({ type: 'wipe' })
      continue
    }

    if (verb === 'set_active' || verb === 'set-active') {
      const slot = args[1]
      if (!slot || args.length !== 2) {
        issue(context, lineNumber, originalLine, 'fastboot set_active 缺少 slot')
        continue
      }
      context.operations.push({ type: 'set-active', slot: normalizeSlot(slot) })
      continue
    }

    if (verb === 'reboot') {
      const target = args[1]?.toLowerCase()
      if (args.length > 2 || (target && !['bootloader', 'fastboot'].includes(target))) {
        issue(context, lineNumber, originalLine, 'fastboot reboot target 不受支援')
        continue
      }
      context.operations.push({
        type: 'reboot',
        target: target === 'bootloader' || target === 'fastboot' ? target : 'system'
      })
      continue
    }

    if (
      (verb === 'flashing' && args[1]?.toLowerCase() === 'lock' && args.length === 2) ||
      (verb === 'oem' && args[1]?.toLowerCase() === 'lock' && args.length === 2)
    ) {
      context.operations.push({ type: 'lock-bootloader', command: args.join(' ').toLowerCase() })
      continue
    }

    if (verb === 'flashing' && args[1]?.toLowerCase() === 'unlock') {
      issue(context, lineNumber, originalLine, '計畫不允許自動解鎖 Bootloader')
      continue
    }

    issue(context, lineNumber, originalLine, `不支援的 fastboot 操作：${verb}`)
  }

  return {
    sourceScript,
    operations: context.operations,
    referencedFiles: [...context.referencedFiles],
    expectedProducts: [...context.expectedProducts],
    unsupportedLines: context.unsupportedLines,
    ignoredLines: context.ignoredLines
  }
}
