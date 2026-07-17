import type { ParsedXiaomiFlashScript } from '../types'
import type { ParseXiaomiScriptOptions } from './normalizeFlashOperation'
import { parseXiaomiBatchDialect } from './parseXiaomiBatchDialect'

export class XiaomiBatchParser {
  parse(
    sourceScript: string,
    content: string,
    options: ParseXiaomiScriptOptions = {}
  ): ParsedXiaomiFlashScript {
    return parseXiaomiBatchDialect(sourceScript, content, options)
  }
}
