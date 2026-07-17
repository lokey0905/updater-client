import type { XiaomiFlashOperation, XiaomiOperationSource, XiaomiScriptIssue } from '../types'

const PARTITION_PATTERN = /^[a-z0-9_-]+$/i
const LITERAL_ARGUMENT_PATTERN = /^[a-z0-9._:+-]+$/i
const SAFE_FAILURE_GUARD =
  /^\|\|\s+(?:@?echo\s+(?:"[^"\r\n]*"|[^&|\r\n]+)\s+&&\s+)?exit\s+\/B\s+1(?:\s+[a-z ]*"?\s+&&\s+exit\s+\/B\s+1)?\s*$/i

export interface XiaomiBatchOperationExtraction {
  operation: XiaomiFlashOperation | null
  referencedFiles: string[]
  issues: XiaomiScriptIssue[]
}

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

function operationSource(sourceScript: string, lineNumber: number): XiaomiOperationSource {
  return { sourceScript, sourceLineStart: lineNumber, sourceLineEnd: lineNumber }
}

function issue(
  sourceScript: string,
  lineNumber: number,
  rawLine: string,
  reason: string,
  classification: XiaomiScriptIssue['classification'] = 'unknown-fastboot-command',
  blocking = true,
  blockType?: string
): XiaomiScriptIssue {
  return {
    classification,
    sourceScript,
    sourceLineStart: lineNumber,
    sourceLineEnd: lineNumber,
    rawLines: [rawLine],
    severity: blocking ? 'blocking' : 'high',
    blocking,
    reason,
    blockType
  }
}

function splitFailureGuard(line: string): string | null {
  const guardIndex = line.indexOf('||')
  if (guardIndex < 0) {
    return /(?:&&|(?<!\|)\|(?!\|)|[<>])/.test(line) ? null : line.trim()
  }
  const command = line.slice(0, guardIndex).trim()
  const guard = line.slice(guardIndex).trim()
  if (!SAFE_FAILURE_GUARD.test(guard)) return null
  if (/(?:&&|(?<!\|)\|(?!\|)|[<>])/.test(command)) return null
  return command
}

function normalizeFastbootTokens(command: string): string[] | null {
  const tokens = tokenize(command)
  if (!tokens || !/^fastboot(?:\.exe)?$/i.test(tokens[0] ?? '')) return null
  const args = tokens.slice(1)
  if (args[0] === '%*') args.shift()
  if (args.some((token) => /%/.test(token) && !/^%~dp0/i.test(token))) return null
  return args
}

function literalOemOperation(
  sourceScript: string,
  lineNumber: number,
  rawLine: string,
  args: string[]
): XiaomiBatchOperationExtraction {
  const command = args[1]?.toLowerCase()
  const commandArgs = args.slice(2)
  if (
    !command ||
    !LITERAL_ARGUMENT_PATTERN.test(command) ||
    commandArgs.some((argument) => !LITERAL_ARGUMENT_PATTERN.test(argument))
  ) {
    return {
      operation: null,
      referencedFiles: [],
      issues: [issue(sourceScript, lineNumber, rawLine, 'OEM 指令不是完整的 literal command。')]
    }
  }

  const operation: XiaomiFlashOperation = {
    type: 'oem',
    command,
    args: commandArgs,
    rawCommand: ['oem', command, ...commandArgs].join(' '),
    sourceScript,
    sourceLine: lineNumber
  }
  if (command === 'unlock' || command === 'edl') {
    return {
      operation,
      referencedFiles: [],
      issues: [
        issue(
          sourceScript,
          lineNumber,
          rawLine,
          `禁止執行 OEM ${command}；此操作不可由使用者確認放行。`,
          'unknown-fastboot-command',
          true,
          `oem-${command}`
        )
      ]
    }
  }
  if (command === 'lock') {
    return {
      operation,
      referencedFiles: [],
      issues: [
        issue(
          sourceScript,
          lineNumber,
          rawLine,
          'OEM lock 必須由獨立的 Bootloader 二次確認流程處理，不可在主要操作序列執行。',
          'opaque-fastboot-vendor',
          true,
          'oem-lock'
        )
      ]
    }
  }
  if (command !== 'cdms' || commandArgs.length > 0) {
    return {
      operation,
      referencedFiles: [],
      issues: [
        issue(
          sourceScript,
          lineNumber,
          rawLine,
          `尚未建立 OEM ${[command, ...commandArgs].join(' ')} 的受限 transport adapter。`,
          'opaque-fastboot-vendor',
          true,
          `oem-${command}`
        )
      ]
    }
  }

  return {
    operation,
    referencedFiles: [],
    issues: [
      issue(
        sourceScript,
        lineNumber,
        rawLine,
        'canonical BAT 中精確的 oem cdms 可在使用者單獨確認後依原始順序執行。',
        'opaque-fastboot-vendor',
        false,
        'xiaomi-oem-cdms'
      )
    ]
  }
}

export function extractLiteralXiaomiBatchOperation(
  sourceScript: string,
  rawLine: string,
  lineNumber: number
): XiaomiBatchOperationExtraction | null {
  const line = rawLine.trim()
  if (!/^fastboot(?:\.exe)?(?:\s|$)/i.test(line)) return null
  if ((line.match(/(?:^|[&|])\s*fastboot(?:\.exe)?(?:\s|$)/gi) ?? []).length !== 1) {
    return {
      operation: null,
      referencedFiles: [],
      issues: [
        issue(
          sourceScript,
          lineNumber,
          rawLine,
          '同一行含有額外 Fastboot command，無法建立固定操作。'
        )
      ]
    }
  }
  const command = splitFailureGuard(line)
  const args = command ? normalizeFastbootTokens(command) : null
  if (!args?.length) {
    return {
      operation: null,
      referencedFiles: [],
      issues: [
        issue(
          sourceScript,
          lineNumber,
          rawLine,
          'Fastboot 行包含未允許的動態參數、pipe、redirection 或 failure guard。'
        )
      ]
    }
  }

  const verb = args[0]?.toLowerCase()
  const source = operationSource(sourceScript, lineNumber)
  if (verb === 'flash') {
    const partition = args[1]
    const archivePath = args[2] ? normalizeXiaomiArchivePath(args[2]) : null
    if (!partition || !PARTITION_PATTERN.test(partition) || !archivePath || args.length !== 3) {
      return {
        operation: null,
        referencedFiles: [],
        issues: [
          issue(
            sourceScript,
            lineNumber,
            rawLine,
            'fastboot flash 必須使用 literal 分區與安全的 archive path。'
          )
        ]
      }
    }
    return {
      operation: { type: 'flash', partition, archivePath, source },
      referencedFiles: [archivePath],
      issues: []
    }
  }
  if (verb === 'erase' || verb === 'format') {
    const partition = args[1]
    if (!partition || !PARTITION_PATTERN.test(partition) || args.length !== 2) {
      return {
        operation: null,
        referencedFiles: [],
        issues: [
          issue(sourceScript, lineNumber, rawLine, `fastboot ${verb} 必須使用單一 literal 分區。`)
        ]
      }
    }
    return { operation: { type: verb, partition, source }, referencedFiles: [], issues: [] }
  }
  if (verb === '-w' && args.length === 1) {
    return { operation: { type: 'wipe', source }, referencedFiles: [], issues: [] }
  }
  if (verb === 'set_active' || verb === 'set-active') {
    const slot = args[1]?.toLowerCase()
    if (!slot || !LITERAL_ARGUMENT_PATTERN.test(slot) || args.length !== 2) {
      return {
        operation: null,
        referencedFiles: [],
        issues: [
          issue(
            sourceScript,
            lineNumber,
            rawLine,
            'fastboot set_active 必須使用單一 literal slot。'
          )
        ]
      }
    }
    return {
      operation: {
        type: 'set-active',
        slot: slot === 'a' || slot === 'b' ? slot : 'other',
        source
      },
      referencedFiles: [],
      issues: []
    }
  }
  if (verb === 'reboot') {
    const target = args[1]?.toLowerCase()
    if (args.length > 2 || (target && target !== 'bootloader' && target !== 'fastboot')) {
      return {
        operation: null,
        referencedFiles: [],
        issues: [
          issue(sourceScript, lineNumber, rawLine, 'fastboot reboot target 不是允許的 literal 值。')
        ]
      }
    }
    return {
      operation: {
        type: 'reboot',
        target: target === 'bootloader' || target === 'fastboot' ? target : 'system',
        source
      },
      referencedFiles: [],
      issues: []
    }
  }
  if (verb === 'oem') return literalOemOperation(sourceScript, lineNumber, rawLine, args)
  if (verb === 'flashing') {
    const flashingCommand = args[1]?.toLowerCase()
    const commandArgs = args.slice(2)
    if (
      !flashingCommand ||
      !LITERAL_ARGUMENT_PATTERN.test(flashingCommand) ||
      commandArgs.some((argument) => !LITERAL_ARGUMENT_PATTERN.test(argument))
    ) {
      return {
        operation: null,
        referencedFiles: [],
        issues: [
          issue(sourceScript, lineNumber, rawLine, 'flashing 指令不是完整的 literal command。')
        ]
      }
    }
    if (flashingCommand === 'lock' && commandArgs.length === 0) {
      return {
        operation: { type: 'lock-bootloader', command: 'flashing lock', source },
        referencedFiles: [],
        issues: []
      }
    }
    const operation: XiaomiFlashOperation = {
      type: 'flashing',
      command: flashingCommand,
      args: commandArgs,
      rawCommand: ['flashing', flashingCommand, ...commandArgs].join(' '),
      source
    }
    return {
      operation,
      referencedFiles: [],
      issues: [
        issue(
          sourceScript,
          lineNumber,
          rawLine,
          flashingCommand === 'unlock'
            ? '禁止由刷機腳本自動解鎖 Bootloader。'
            : `尚未允許 literal flashing ${flashingCommand}。`,
          'unknown-fastboot-command',
          true,
          `flashing-${flashingCommand}`
        )
      ]
    }
  }

  return {
    operation: null,
    referencedFiles: [],
    issues: [
      issue(
        sourceScript,
        lineNumber,
        rawLine,
        `不支援的 literal Fastboot 操作：${verb ?? 'unknown'}。`
      )
    ]
  }
}
