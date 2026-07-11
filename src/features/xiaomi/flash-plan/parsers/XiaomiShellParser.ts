import type { ParsedXiaomiFlashScript } from '../types'
import { parseXiaomiScriptLines } from './normalizeFlashOperation'

export class XiaomiShellParser {
  parse(sourceScript: string, content: string): ParsedXiaomiFlashScript {
    return parseXiaomiScriptLines(sourceScript, content, 'shell')
  }
}
