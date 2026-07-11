import type { XiaomiDeviceIndexEntry, XiaomiDeviceSearchResult } from '../types'

export const MAX_DEVICE_SUGGESTIONS = 12

export function normalizeDeviceSearchText(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
}

function scoreEntry(
  entry: XiaomiDeviceIndexEntry,
  normalizedQuery: string,
  queryTokens: string[]
): number {
  const codename = normalizeDeviceSearchText(entry.codename)
  const names = [entry.displayName, ...entry.aliases].map(normalizeDeviceSearchText)

  if (codename === normalizedQuery) return 1000
  if (codename.startsWith(normalizedQuery)) return 900
  if (names.some((name) => name === normalizedQuery)) return 800
  if (names.some((name) => name.startsWith(normalizedQuery))) return 700
  if (queryTokens.every((token) => entry.normalizedSearchText.includes(token))) return 600
  if (
    entry.normalizedSearchText.includes(normalizedQuery) ||
    queryTokens.some((token) => entry.normalizedSearchText.includes(token))
  ) {
    return 500
  }

  return 0
}

export function searchXiaomiDevices(
  entries: XiaomiDeviceIndexEntry[],
  query: string,
  limit = MAX_DEVICE_SUGGESTIONS
): XiaomiDeviceSearchResult[] {
  const normalizedQuery = normalizeDeviceSearchText(query)
  if (!normalizedQuery) return []

  const queryTokens = normalizedQuery.split(' ')
  return entries
    .map((entry) => ({
      entry,
      score: scoreEntry(entry, normalizedQuery, queryTokens)
    }))
    .filter((result) => result.score > 0)
    .sort(
      (first, second) =>
        second.score - first.score ||
        first.entry.codename.localeCompare(second.entry.codename, undefined, {
          sensitivity: 'base'
        })
    )
    .slice(0, Math.max(0, limit))
}
