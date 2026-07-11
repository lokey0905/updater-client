import type { XiaomiCatalogSourceResult } from './types'

export class CatalogParseError extends Error {
  constructor(message = 'ROM 資料來源格式可能已變更，無法安全解析。') {
    super(message)
    this.name = 'CatalogParseError'
  }
}

export class CatalogNetworkError extends Error {
  readonly sources: XiaomiCatalogSourceResult[]
  readonly reason: 'network' | 'parse'

  constructor(sources: XiaomiCatalogSourceResult[], reason: 'network' | 'parse' = 'network') {
    super(
      reason === 'parse'
        ? 'ROM 資料來源格式可能已變更，無法安全解析。'
        : '無法連線至 ROM 資料來源，請稍後再試。'
    )
    this.name = 'CatalogNetworkError'
    this.sources = sources
    this.reason = reason
  }
}

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException
    ? error.name === 'AbortError'
    : error instanceof Error && error.name === 'AbortError'
}
