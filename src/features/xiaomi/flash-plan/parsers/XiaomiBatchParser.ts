import type { ParsedXiaomiFlashScript } from '../types'
import { parseXiaomiScriptLines } from './normalizeFlashOperation'

export class XiaomiBatchParser {
  parse(sourceScript: string, content: string): ParsedXiaomiFlashScript {
    return parseXiaomiScriptLines(sourceScript, content, 'batch')
  }
}
