export type XiaomiFlashOperation =
  | {
      type: 'assert-product'
      allowedProducts: string[]
    }
  | {
      type: 'flash'
      partition: string
      archivePath: string
    }
  | {
      type: 'erase'
      partition: string
    }
  | {
      type: 'format'
      partition: string
    }
  | {
      type: 'wipe'
    }
  | {
      type: 'set-active'
      slot: 'a' | 'b' | 'other'
    }
  | {
      type: 'reboot'
      target: 'system' | 'bootloader' | 'fastboot'
    }
  | {
      type: 'lock-bootloader'
      command: string
    }

export interface ScriptParseIssue {
  lineNumber: number
  line: string
  reason: string
}

export interface ParsedXiaomiFlashScript {
  sourceScript: string
  operations: XiaomiFlashOperation[]
  referencedFiles: string[]
  expectedProducts: string[]
  unsupportedLines: ScriptParseIssue[]
  ignoredLines: ScriptParseIssue[]
}

export type XiaomiFlashPlanMode = 'clean-all' | 'save-user-data' | 'clean-all-and-lock'

export interface XiaomiFlashPlan {
  mode: XiaomiFlashPlanMode
  sourceScript: string
  operations: XiaomiFlashOperation[]
  referencedFiles: string[]
  missingFiles: string[]
  unsupportedLines: ScriptParseIssue[]
  ignoredLines: ScriptParseIssue[]
  expectedProducts: string[]
  effects: {
    wipesUserdata: boolean
    wipesMetadata: boolean
    locksBootloader: boolean
    changesSlot: boolean
    requiresFastbootd: boolean
    flashesCriticalPartitions: boolean
  }
  executable: boolean
}
