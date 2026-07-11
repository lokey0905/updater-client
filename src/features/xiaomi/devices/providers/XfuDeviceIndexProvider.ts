import { getXfuSourceConfig, type XiaomiFirmwareUpdaterSourceConfig } from '@/config/xfuSource'
import { parse } from 'yaml'

import { isAbortError } from '../../catalog/errors'
import { normalizeXiaomiCodename } from '../../catalog/utils/codename'
import { normalizeDeviceSearchText } from '../services/deviceSearchService'
import type { XiaomiDeviceIndexEntry, XiaomiDeviceIndexResult } from '../types'
import type { DeviceIndexProvider } from './DeviceIndexProvider'

const DEFAULT_CACHE_TTL_MS = 15 * 60 * 1000

interface DeviceIndexCacheEntry {
  expiresAt: number
  result: XiaomiDeviceIndexResult
}

export class DeviceIndexError extends Error {
  constructor(message = '無法讀取 Xiaomi 機型索引，請稍後再試。') {
    super(message)
    this.name = 'DeviceIndexError'
  }
}

function createAbortError(): DOMException {
  return new DOMException('The operation was aborted.', 'AbortError')
}

function isStringRecord(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  return Object.values(value).every((entry) => typeof entry === 'string')
}

export function parseXfuDeviceNamesYaml(source: string): XiaomiDeviceIndexEntry[] {
  let document: unknown
  try {
    document = parse(source)
  } catch {
    throw new DeviceIndexError('Xiaomi 機型索引格式可能已變更，無法安全解析。')
  }

  if (!isStringRecord(document)) {
    throw new DeviceIndexError('Xiaomi 機型索引格式可能已變更，無法安全解析。')
  }

  const entries: XiaomiDeviceIndexEntry[] = []
  for (const [rawCodename, rawName] of Object.entries(document)) {
    let codename: string
    try {
      codename = normalizeXiaomiCodename(rawCodename)
    } catch {
      continue
    }

    const aliases = rawName
      .split('/')
      .map((alias) => alias.trim().replace(/\s+/g, ' '))
      .filter(Boolean)
    if (aliases.length === 0) continue

    const displayName = aliases.join(' / ')
    entries.push({
      codename,
      displayName,
      aliases,
      normalizedSearchText: normalizeDeviceSearchText(
        `${codename} ${displayName} ${aliases.join(' ')}`
      )
    })
  }

  return entries.sort((first, second) =>
    first.displayName.localeCompare(second.displayName, undefined, {
      numeric: true,
      sensitivity: 'base'
    })
  )
}

export class XfuDeviceIndexProvider implements DeviceIndexProvider {
  private cache: DeviceIndexCacheEntry | null = null
  private readonly config: XiaomiFirmwareUpdaterSourceConfig
  private readonly fetchImplementation: typeof fetch
  private readonly cacheTtlMs: number

  constructor(
    config: XiaomiFirmwareUpdaterSourceConfig = getXfuSourceConfig(),
    fetchImplementation: typeof fetch = globalThis.fetch.bind(globalThis),
    cacheTtlMs = DEFAULT_CACHE_TTL_MS
  ) {
    this.config = config
    this.fetchImplementation = fetchImplementation
    this.cacheTtlMs = cacheTtlMs
  }

  async getDevices(
    options: {
      signal?: AbortSignal
      forceRefresh?: boolean
    } = {}
  ): Promise<XiaomiDeviceIndexResult> {
    if (options.signal?.aborted) throw createAbortError()
    if (!options.forceRefresh && this.cache && this.cache.expiresAt > Date.now()) {
      return this.cache.result
    }

    const sourceUrl = [
      this.config.rawBaseUrl.replace(/\/+$/, ''),
      this.config.owner,
      this.config.repository,
      this.config.ref,
      'data',
      'names.yml'
    ].join('/')

    let response: Response
    try {
      response = await this.fetchImplementation(sourceUrl, {
        signal: options.signal
      })
    } catch (error: unknown) {
      if (isAbortError(error)) throw error
      throw new DeviceIndexError()
    }

    if (!response.ok) throw new DeviceIndexError()

    const entries = parseXfuDeviceNamesYaml(await response.text())
    const result: XiaomiDeviceIndexResult = {
      entries,
      sourceUrl,
      fetchedAt: new Date().toISOString()
    }
    this.cache = {
      expiresAt: Date.now() + this.cacheTtlMs,
      result
    }
    return result
  }
}
