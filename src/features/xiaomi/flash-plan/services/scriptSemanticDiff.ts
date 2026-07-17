import type {
  ConflictingOperationDiff,
  OperationDiffEntry,
  ReorderedOperationDiff,
  ScriptSemanticDiff,
  ScriptSemanticDiffWarning,
  XiaomiFlashOperation
} from '../types'

export function getXiaomiOperationKey(operation: XiaomiFlashOperation): string {
  switch (operation.type) {
    case 'assert-product':
      return `assert-product:${[...operation.allowedProducts].sort().join(',')}`
    case 'assert-anti-rollback':
      return `assert-anti-rollback:${operation.packageVersion}`
    case 'conditional':
      return `conditional:${operation.condition.variable}=${operation.condition.expectedValue}:then=${operation.then
        .map(getXiaomiOperationKey)
        .join('|')}:else=${operation.else.map(getXiaomiOperationKey).join('|')}`
    case 'flash':
      return `flash:${operation.partition}:${operation.archivePath}`
    case 'erase':
    case 'format':
      return `${operation.type}:${operation.partition}`
    case 'wipe':
      return 'wipe'
    case 'set-active':
      return `set-active:${operation.slot}`
    case 'reboot':
      return `reboot:${operation.target}`
    case 'lock-bootloader':
      return `lock:${operation.command}`
    case 'oem':
      return ['vendor-command', 'oem', operation.command, ...operation.args].join(':')
    case 'flashing':
      return `flashing:${operation.command}:${operation.args.join(',')}`
  }
}

function operationIdentity(operation: XiaomiFlashOperation): string {
  if (operation.type === 'flash') return `flash:${operation.partition}`
  if (operation.type === 'conditional') return `conditional:${operation.condition.variable}`
  if (operation.type === 'assert-product') return 'assert-product'
  if (operation.type === 'assert-anti-rollback') return 'assert-anti-rollback'
  return getXiaomiOperationKey(operation)
}

function entries(operations: XiaomiFlashOperation[]): OperationDiffEntry[] {
  return operations.map((operation, index) => ({
    key: getXiaomiOperationKey(operation),
    operation,
    index
  }))
}

function consumeMatches(
  source: OperationDiffEntry[],
  target: OperationDiffEntry[]
): { only: OperationDiffEntry[]; matched: Array<[OperationDiffEntry, OperationDiffEntry]> } {
  const remaining = [...target]
  const only: OperationDiffEntry[] = []
  const matched: Array<[OperationDiffEntry, OperationDiffEntry]> = []
  for (const entry of source) {
    const index = remaining.findIndex((candidate) => candidate.key === entry.key)
    const candidate = index >= 0 ? remaining[index] : undefined
    if (!candidate) only.push(entry)
    else {
      matched.push([entry, candidate])
      remaining.splice(index, 1)
    }
  }
  return { only, matched }
}

function reorderedEntries(
  matched: Array<[OperationDiffEntry, OperationDiffEntry]>
): ReorderedOperationDiff[] {
  const byBatch = [...matched].sort((a, b) => a[0].index - b[0].index)
  return byBatch.flatMap(([batch, shell], index) => {
    const previousShellIndex = byBatch[index - 1]?.[1].index ?? -1
    const nextShellIndex = byBatch[index + 1]?.[1].index ?? Number.POSITIVE_INFINITY
    if (shell.index > previousShellIndex && shell.index < nextShellIndex) return []
    return [{ key: batch.key, batchIndex: batch.index, shellIndex: shell.index }]
  })
}

function conflictingEntries(
  onlyInBatch: OperationDiffEntry[],
  onlyInShell: OperationDiffEntry[]
): ConflictingOperationDiff[] {
  const remainingShell = [...onlyInShell]
  return onlyInBatch.flatMap((batch) => {
    const identity = operationIdentity(batch.operation)
    const index = remainingShell.findIndex(
      (shell) => operationIdentity(shell.operation) === identity
    )
    const shell = index >= 0 ? remainingShell[index] : undefined
    if (!shell) return []
    remainingShell.splice(index, 1)
    return [{ identity, batch, shell }]
  })
}

function isAssertionOrConditional(entry: OperationDiffEntry): boolean {
  return (
    entry.operation.type === 'assert-product' ||
    entry.operation.type === 'assert-anti-rollback' ||
    entry.operation.type === 'conditional'
  )
}

function isLockOperation(operation: XiaomiFlashOperation): boolean {
  return (
    operation.type === 'lock-bootloader' ||
    (operation.type === 'oem' && operation.command === 'lock') ||
    (operation.type === 'flashing' && operation.command === 'lock')
  )
}

function changesDestructiveEffect(operation: XiaomiFlashOperation): boolean {
  if (isLockOperation(operation)) return true
  if (operation.type === 'erase' || operation.type === 'format' || operation.type === 'wipe') {
    return true
  }
  return operation.type === 'flash' && /^(?:userdata|metadata)$/i.test(operation.partition)
}

function classificationForOperations(
  operations: XiaomiFlashOperation[],
  fallback: ScriptSemanticDiffWarning['classification']
): ScriptSemanticDiffWarning['classification'] {
  if (
    operations.some(
      (operation) =>
        operation.type === 'assert-product' || operation.type === 'assert-anti-rollback'
    )
  ) {
    return 'assertion-difference'
  }
  if (operations.some((operation) => operation.type === 'conditional')) {
    return 'conditional-difference'
  }
  if (operations.some(isLockOperation)) return 'lock-difference'
  if (operations.some(changesDestructiveEffect)) return 'destructive-effect-difference'
  return fallback
}

function barrierPrefix(operations: XiaomiFlashOperation[], index: number): string {
  return operations
    .slice(0, index)
    .filter(
      (operation) =>
        operation.type === 'reboot' ||
        operation.type === 'set-active' ||
        operation.type === 'lock-bootloader' ||
        operation.type === 'conditional' ||
        isLockOperation(operation)
    )
    .map(getXiaomiOperationKey)
    .join('|')
}

function isIndependentFlashReorder(
  reordered: ReorderedOperationDiff,
  matched: Array<[OperationDiffEntry, OperationDiffEntry]>,
  batchOperations: XiaomiFlashOperation[],
  shellOperations: XiaomiFlashOperation[]
): boolean {
  const pair = matched.find(
    ([batch, shell]) => batch.index === reordered.batchIndex && shell.index === reordered.shellIndex
  )
  if (!pair) return false
  const [batch, shell] = pair
  if (
    batch.key !== shell.key ||
    batch.operation.type !== 'flash' ||
    shell.operation.type !== 'flash' ||
    batch.operation.archivePath !== shell.operation.archivePath ||
    barrierPrefix(batchOperations, batch.index) !== barrierPrefix(shellOperations, shell.index)
  ) {
    return false
  }
  const batchPartition = batch.operation.partition

  return matched.some(([otherBatch, otherShell]) => {
    if (
      otherBatch.key === batch.key ||
      otherBatch.operation.type !== 'flash' ||
      otherShell.operation.type !== 'flash' ||
      otherBatch.operation.partition === batchPartition
    ) {
      return false
    }
    const batchOrder = Math.sign(otherBatch.index - batch.index)
    const shellOrder = Math.sign(otherShell.index - shell.index)
    return batchOrder !== 0 && shellOrder !== 0 && batchOrder !== shellOrder
  })
}

function createWarnings(
  onlyInBatch: OperationDiffEntry[],
  onlyInShell: OperationDiffEntry[],
  conflicting: ConflictingOperationDiff[],
  reordered: ReorderedOperationDiff[],
  matched: Array<[OperationDiffEntry, OperationDiffEntry]>,
  batchOperations: XiaomiFlashOperation[],
  shellOperations: XiaomiFlashOperation[]
): ScriptSemanticDiffWarning[] {
  const warnings: ScriptSemanticDiffWarning[] = []
  const conflictingBatch = new Set(
    conflicting.map((entry) => `${entry.batch.index}:${entry.batch.key}`)
  )
  const conflictingShell = new Set(
    conflicting.map((entry) => `${entry.shell.index}:${entry.shell.key}`)
  )

  for (const conflict of conflicting) {
    const classification = classificationForOperations(
      [conflict.batch.operation, conflict.shell.operation],
      'conflicting-operation'
    )
    warnings.push({
      classification,
      key: conflict.identity,
      severity: 'high',
      blocking: false,
      reason: `BAT 與 SH 對 ${conflict.identity} 使用不同操作內容。`,
      batch: conflict.batch,
      shell: conflict.shell
    })
  }

  for (const entry of onlyInBatch) {
    if (conflictingBatch.has(`${entry.index}:${entry.key}`)) continue
    const classification = classificationForOperations([entry.operation], 'only-in-batch')
    warnings.push({
      classification,
      key: entry.key,
      severity: 'high',
      blocking: false,
      reason: `操作只存在於 canonical BAT：${entry.key}。`,
      batch: entry
    })
  }

  for (const entry of onlyInShell) {
    if (conflictingShell.has(`${entry.index}:${entry.key}`)) continue
    const classification = classificationForOperations([entry.operation], 'only-in-shell')
    warnings.push({
      classification,
      key: entry.key,
      severity: 'high',
      blocking: false,
      reason: `操作只存在於 SH，不會加入 canonical BAT execution plan：${entry.key}。`,
      shell: entry
    })
  }

  for (const entry of reordered) {
    const pair = matched.find(
      ([batch, shell]) => batch.index === entry.batchIndex && shell.index === entry.shellIndex
    )
    const independent = isIndependentFlashReorder(entry, matched, batchOperations, shellOperations)
    warnings.push({
      classification: independent ? 'reordered-independent-flash' : 'conflicting-operation',
      key: entry.key,
      severity: independent ? 'info' : 'high',
      blocking: false,
      reason: independent
        ? `相同 literal flash 在 BAT #${entry.batchIndex + 1} 與 SH #${entry.shellIndex + 1} 的順序不同，且未跨越 reboot、set-active、lock 或 conditional。`
        : `操作順序差異可能跨越狀態邊界：BAT #${entry.batchIndex + 1}／SH #${entry.shellIndex + 1}。`,
      ...(pair ? { batch: pair[0], shell: pair[1] } : {})
    })
  }
  return warnings
}

export function createScriptSemanticDiff(
  batchOperations: XiaomiFlashOperation[],
  shellOperations: XiaomiFlashOperation[]
): ScriptSemanticDiff {
  const batchEntries = entries(batchOperations)
  const shellEntries = entries(shellOperations)
  const batchMatches = consumeMatches(batchEntries, shellEntries)
  const shellMatches = consumeMatches(shellEntries, batchEntries)
  const conflicting = conflictingEntries(batchMatches.only, shellMatches.only)
  const reordered = reorderedEntries(batchMatches.matched)
  const assertionDifferences = [...batchMatches.only, ...shellMatches.only].filter(
    (entry) =>
      entry.operation.type === 'assert-product' || entry.operation.type === 'assert-anti-rollback'
  )
  const conditionalDifferences = [...batchMatches.only, ...shellMatches.only].filter(
    (entry) => entry.operation.type === 'conditional'
  )
  const warnings = createWarnings(
    batchMatches.only,
    shellMatches.only,
    conflicting,
    reordered,
    batchMatches.matched,
    batchOperations,
    shellOperations
  )
  const severity = warnings.some((warning) => warning.severity === 'high')
    ? 'high'
    : warnings.length > 0
      ? 'warning'
      : 'none'

  return {
    onlyInBatch: batchMatches.only,
    onlyInShell: shellMatches.only,
    reordered,
    conflicting,
    assertionDifferences,
    conditionalDifferences,
    warnings,
    hasDifferences: warnings.length > 0,
    severity
  }
}

export function emptyScriptSemanticDiff(): ScriptSemanticDiff {
  return {
    onlyInBatch: [],
    onlyInShell: [],
    reordered: [],
    conflicting: [],
    assertionDifferences: [],
    conditionalDifferences: [],
    warnings: [],
    hasDifferences: false,
    severity: 'none'
  }
}

export function operationDiffHasAssertionsOrConditionals(diff: ScriptSemanticDiff): boolean {
  return [...diff.onlyInBatch, ...diff.onlyInShell].some(isAssertionOrConditional)
}
