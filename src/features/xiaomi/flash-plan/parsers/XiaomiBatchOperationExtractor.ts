import type {
  XiaomiFastbootCommandNamespace,
  XiaomiFastbootCommandOperation,
  XiaomiFastbootCommandRisk,
  XiaomiFlashOperation,
  XiaomiOperationSource,
  XiaomiScriptIssue
} from '../types'

const PARTITION_PATTERN = /^[a-z0-9_-]+$/i
const LITERAL_ARGUMENT_PATTERN = /^[a-z0-9._:+-]+$/i
const FASTBOOT_PROTOCOL_COMMAND_BYTES = 64
const HOST_SIDE_FASTBOOT_COMMANDS = new Set([
  'boot',
  'devices',
  'download',
  'fetch',
  'stage',
  'update',
  'upload'
])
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

function literalCommand(
  sourceScript: string,
  lineNumber: number,
  namespace: XiaomiFastbootCommandNamespace,
  command: string,
  args: string[],
  risk: XiaomiFastbootCommandRisk
): XiaomiFastbootCommandOperation | null {
  const rawCommand = [namespace === 'generic' ? '' : namespace, command, ...args]
    .filter(Boolean)
    .join(' ')
  if (new TextEncoder().encode(rawCommand).byteLength > FASTBOOT_PROTOCOL_COMMAND_BYTES) return null
  return {
    type: 'fastboot-command',
    namespace,
    command,
    args: Object.freeze([...args]),
    rawCommand,
    risk,
    sourceScript,
    sourceLine: lineNumber
  }
}

function oemRisk(command: string): XiaomiFastbootCommandRisk {
  if (command === 'device-info') return 'read-only'
  if (command === 'cdms') return 'vendor-state-change'
  if (command === 'lock') return 'bootloader-lock'
  if (command === 'unlock' || command === 'unlock-go') return 'bootloader-unlock'
  if (command === 'edl') return 'mode-transition'
  return 'opaque-vendor'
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

  const risk = oemRisk(command)
  const operation = literalCommand(sourceScript, lineNumber, 'oem', command, commandArgs, risk)
  if (!operation) {
    return {
      operation: null,
      referencedFiles: [],
      issues: [issue(sourceScript, lineNumber, rawLine, 'OEM 指令超過 Fastboot protocol 長度。')]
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
        risk === 'read-only'
          ? 'canonical BAT 中的唯讀 OEM 指令已轉為受限裝置操作。'
          : `canonical BAT 中的 literal OEM 指令已解析；執行前需依 ${risk} 風險確認。`,
        'opaque-fastboot-vendor',
        false,
        `oem-${command}`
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
  if (verb === 'getvar') {
    const variable = args[1]?.toLowerCase()
    if (!variable || !LITERAL_ARGUMENT_PATTERN.test(variable) || args.length !== 2) {
      return {
        operation: null,
        referencedFiles: [],
        issues: [issue(sourceScript, lineNumber, rawLine, 'getvar 必須使用單一 literal 變數名稱。')]
      }
    }
    const operation = literalCommand(
      sourceScript,
      lineNumber,
      'generic',
      'getvar',
      [variable],
      'read-only'
    )
    return operation
      ? { operation, referencedFiles: [], issues: [] }
      : {
          operation: null,
          referencedFiles: [],
          issues: [issue(sourceScript, lineNumber, rawLine, 'Fastboot 指令超過 protocol 長度。')]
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
    const risk: XiaomiFastbootCommandRisk = flashingCommand.includes('unlock')
      ? 'bootloader-unlock'
      : flashingCommand.includes('lock')
        ? 'bootloader-lock'
        : 'opaque-vendor'
    const operation = literalCommand(
      sourceScript,
      lineNumber,
      'flashing',
      flashingCommand,
      commandArgs,
      risk
    )
    if (!operation) {
      return {
        operation: null,
        referencedFiles: [],
        issues: [issue(sourceScript, lineNumber, rawLine, 'flashing 指令超過 protocol 長度。')]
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
          `literal flashing ${flashingCommand} 已解析；執行前需依 ${risk} 風險確認。`,
          'opaque-fastboot-vendor',
          false,
          `flashing-${flashingCommand}`
        )
      ]
    }
  }

  if (verb && HOST_SIDE_FASTBOOT_COMMANDS.has(verb)) {
    return {
      operation: null,
      referencedFiles: [],
      issues: [
        issue(
          sourceScript,
          lineNumber,
          rawLine,
          `fastboot ${verb} 需要主機端資料或 CLI 行為，不能轉成單一受限裝置命令。`
        )
      ]
    }
  }

  if (
    verb &&
    LITERAL_ARGUMENT_PATTERN.test(verb) &&
    args.slice(1).every((argument) => LITERAL_ARGUMENT_PATTERN.test(argument))
  ) {
    const operation = literalCommand(
      sourceScript,
      lineNumber,
      'generic',
      verb,
      args.slice(1),
      'opaque-vendor'
    )
    if (operation) {
      return {
        operation,
        referencedFiles: [],
        issues: [
          issue(
            sourceScript,
            lineNumber,
            rawLine,
            `literal Fastboot 指令 ${operation.rawCommand} 已解析為受限裝置操作。`,
            'opaque-fastboot-vendor',
            false,
            `fastboot-${verb}`
          )
        ]
      }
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
