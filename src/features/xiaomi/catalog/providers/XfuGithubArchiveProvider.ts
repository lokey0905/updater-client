import { getXfuSourceConfig, type XiaomiFirmwareUpdaterSourceConfig } from '@/config/xfuSource'

import { CatalogNetworkError, CatalogParseError, isAbortError } from '../errors'
import { parseXfuArchiveMarkdown } from '../parsers/xfuArchiveParser'
import { mergeXiaomiFastbootRoms } from '../services/romCatalogService'
import type {
  XiaomiCatalogSourceResult,
  XiaomiFastbootRom,
  XiaomiOperatingSystem,
  XiaomiRomCatalogResult
} from '../types'
import { normalizeXiaomiCodename } from '../utils/codename'
import type { RomCatalogProvider } from './RomCatalogProvider'

const DEFAULT_CACHE_TTL_MS = 15 * 60 * 1000

interface CacheEntry {
  expiresAt: number
  result: XiaomiRomCatalogResult
}

interface SourceArchiveResult {
  source: XiaomiCatalogSourceResult
  roms: XiaomiFastbootRom[]
}

class SourceArchiveError extends Error {
  readonly operatingSystem: XiaomiOperatingSystem
  readonly url: string
  readonly parseFailure: boolean

  constructor(
    operatingSystem: XiaomiOperatingSystem,
    url: string,
    message: string,
    parseFailure = false
  ) {
    super(message)
    this.name = 'SourceArchiveError'
    this.operatingSystem = operatingSystem
    this.url = url
    this.parseFailure = parseFailure
  }
}

function createAbortError(): DOMException {
  return new DOMException('The operation was aborted.', 'AbortError')
}

export class XfuGithubArchiveProvider implements RomCatalogProvider {
  private readonly cache = new Map<string, CacheEntry>()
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

  async getFastbootRoms(
    codename: string,
    options: {
      signal?: AbortSignal
      forceRefresh?: boolean
    } = {}
  ): Promise<XiaomiRomCatalogResult> {
    const normalizedCodename = normalizeXiaomiCodename(codename)
    if (options.signal?.aborted) throw createAbortError()

    const cacheKey = `${this.config.ref}:${normalizedCodename}`
    const cached = this.cache.get(cacheKey)
    if (!options.forceRefresh && cached && cached.expiresAt > Date.now()) {
      return cached.result
    }
    if (cached) this.cache.delete(cacheKey)

    const miuiUrl = this.buildArchiveUrl('MIUI', normalizedCodename)
    const hyperosUrl = this.buildArchiveUrl('HyperOS', normalizedCodename)
    const settledSources = await Promise.allSettled([
      this.fetchArchive('MIUI', normalizedCodename, miuiUrl, options.signal),
      this.fetchArchive('HyperOS', normalizedCodename, hyperosUrl, options.signal)
    ])

    if (
      options.signal?.aborted ||
      settledSources.some((settled) => this.isAbortedResult(settled))
    ) {
      throw createAbortError()
    }

    const miui = this.resolveSourceResult(settledSources[0], 'MIUI', miuiUrl)
    const hyperos = this.resolveSourceResult(settledSources[1], 'HyperOS', hyperosUrl)
    const sourceResults = [miui, hyperos]

    if (sourceResults.every((outcome) => outcome.source.status === 'failed')) {
      const allParseFailures = settledSources.every(
        (settled) =>
          settled.status === 'rejected' &&
          settled.reason instanceof SourceArchiveError &&
          settled.reason.parseFailure
      )
      throw new CatalogNetworkError(
        sourceResults.map((outcome) => outcome.source),
        allParseFailures ? 'parse' : 'network'
      )
    }

    const result: XiaomiRomCatalogResult = {
      codename: normalizedCodename,
      roms: mergeXiaomiFastbootRoms(miui.roms, hyperos.roms),
      sources: {
        miui: miui.source,
        hyperos: hyperos.source
      },
      fetchedAt: new Date().toISOString()
    }

    this.cache.set(cacheKey, {
      expiresAt: Date.now() + this.cacheTtlMs,
      result
    })

    return result
  }

  private buildArchiveUrl(operatingSystem: XiaomiOperatingSystem, codename: string): string {
    const archive = operatingSystem === 'MIUI' ? 'miui' : 'hyperos'
    return [
      this.config.rawBaseUrl.replace(/\/+$/, ''),
      this.config.owner,
      this.config.repository,
      this.config.ref,
      'pages',
      archive,
      'full',
      `${codename}.md`
    ].join('/')
  }

  private async fetchArchive(
    operatingSystem: XiaomiOperatingSystem,
    codename: string,
    url: string,
    signal?: AbortSignal
  ): Promise<SourceArchiveResult> {
    let response: Response
    try {
      response = await this.fetchImplementation(url, { signal })
    } catch (error: unknown) {
      if (isAbortError(error)) throw error
      throw new SourceArchiveError(operatingSystem, url, `${operatingSystem} 資料來源連線失敗。`)
    }

    if (response.status === 404) {
      return {
        source: {
          operatingSystem,
          url,
          status: 'not-found',
          recordCount: 0
        },
        roms: []
      }
    }

    if (!response.ok) {
      throw new SourceArchiveError(
        operatingSystem,
        url,
        `${operatingSystem} 資料來源回應 HTTP ${response.status}。`
      )
    }

    try {
      const roms = parseXfuArchiveMarkdown(await response.text(), {
        codename,
        operatingSystem,
        sourceUrl: url
      })
      return {
        source: {
          operatingSystem,
          url,
          status: 'success',
          recordCount: roms.length
        },
        roms
      }
    } catch (error: unknown) {
      if (error instanceof CatalogParseError) {
        throw new SourceArchiveError(operatingSystem, url, error.message, true)
      }
      throw error
    }
  }

  private resolveSourceResult(
    settled: PromiseSettledResult<SourceArchiveResult>,
    operatingSystem: XiaomiOperatingSystem,
    url: string
  ): SourceArchiveResult {
    if (settled.status === 'fulfilled') return settled.value

    const errorMessage =
      settled.reason instanceof SourceArchiveError
        ? settled.reason.message
        : `${operatingSystem} 資料來源讀取失敗。`

    return {
      source: {
        operatingSystem,
        url,
        status: 'failed',
        recordCount: 0,
        errorMessage
      },
      roms: []
    }
  }

  private isAbortedResult(settled: PromiseSettledResult<SourceArchiveResult>): boolean {
    return settled.status === 'rejected' && isAbortError(settled.reason)
  }
}
