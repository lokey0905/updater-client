import { getXfuSourceConfig, type XiaomiFirmwareUpdaterSourceConfig } from '@/config/xfuSource'

import { isAbortError } from '../../catalog/errors'
import type { XiaomiFastbootRom } from '../../catalog/types'
import { normalizeXiaomiCodename } from '../../catalog/utils/codename'
import { parseXfuRomDetailMarkdown, RomDetailParseError } from '../parsers/xfuRomDetailParser'
import type { XiaomiFastbootRomDetails } from '../types'
import type { RomDetailProvider } from './RomDetailProvider'

const DEFAULT_CACHE_TTL_MS = 15 * 60 * 1000
const VERSION_PATTERN = /^[a-z0-9][a-z0-9._-]{0,99}$/i

interface DetailCacheEntry {
  expiresAt: number
  details: XiaomiFastbootRomDetails
}

export class RomDetailNetworkError extends Error {
  constructor(message = '無法讀取 ROM 詳細資料，請稍後再試。') {
    super(message)
    this.name = 'RomDetailNetworkError'
  }
}

function createAbortError(): DOMException {
  return new DOMException('The operation was aborted.', 'AbortError')
}

export class XfuGithubRomDetailProvider implements RomDetailProvider {
  private readonly cache = new Map<string, DetailCacheEntry>()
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

  async getFastbootRomDetails(
    rom: XiaomiFastbootRom,
    options: {
      signal?: AbortSignal
      forceRefresh?: boolean
    } = {}
  ): Promise<XiaomiFastbootRomDetails> {
    const codename = normalizeXiaomiCodename(rom.codename)
    if (
      !VERSION_PATTERN.test(rom.version) ||
      rom.version.includes('..') ||
      options.signal?.aborted
    ) {
      if (options.signal?.aborted) throw createAbortError()
      throw new RomDetailParseError('ROM 版本格式不正確。')
    }

    const cacheKey = `${this.config.ref}:${rom.operatingSystem}:${codename}:${rom.version}`
    const cached = this.cache.get(cacheKey)
    if (!options.forceRefresh && cached && cached.expiresAt > Date.now()) {
      return cached.details
    }

    const archive = rom.operatingSystem === 'MIUI' ? 'miui' : 'hyperos'
    const sourceUrl = [
      this.config.rawBaseUrl.replace(/\/+$/, ''),
      this.config.owner,
      this.config.repository,
      this.config.ref,
      'pages',
      archive,
      'updates',
      codename,
      `${encodeURIComponent(rom.version)}.md`
    ].join('/')

    let response: Response
    try {
      response = await this.fetchImplementation(sourceUrl, {
        signal: options.signal
      })
    } catch (error: unknown) {
      if (isAbortError(error)) throw error
      throw new RomDetailNetworkError()
    }
    if (response.status === 404) {
      throw new RomDetailNetworkError('找不到此 ROM 的上游詳細資料。')
    }
    if (!response.ok) throw new RomDetailNetworkError()

    const details = parseXfuRomDetailMarkdown(await response.text(), {
      rom,
      sourceUrl
    })
    this.cache.set(cacheKey, {
      expiresAt: Date.now() + this.cacheTtlMs,
      details
    })
    return details
  }
}
