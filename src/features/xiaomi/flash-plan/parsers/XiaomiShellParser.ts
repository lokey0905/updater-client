import type { ParsedXiaomiFlashScript } from '../types'
import { parseXiaomiScriptLines, type ParseXiaomiScriptOptions } from './normalizeFlashOperation'

export class XiaomiShellParser {
  parse(
    sourceScript: string,
    content: string,
    options: ParseXiaomiScriptOptions = {}
  ): ParsedXiaomiFlashScript {
    return parseXiaomiScriptLines(sourceScript, content, 'shell', options)
  }
}
