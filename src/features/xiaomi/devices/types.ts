export interface XiaomiDeviceIndexEntry {
  codename: string
  displayName: string
  aliases: string[]
  normalizedSearchText: string
}

export interface XiaomiDeviceIndexResult {
  entries: XiaomiDeviceIndexEntry[]
  sourceUrl: string
  fetchedAt: string
}

export interface XiaomiDeviceSearchResult {
  entry: XiaomiDeviceIndexEntry
  score: number
}
