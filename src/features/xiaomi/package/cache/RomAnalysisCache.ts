import type { XiaomiFlashPlan } from '../../flash-plan/types'
import type { XiaomiPackageInspection } from '../types'
import {
  ROM_ANALYSIS_SCHEMA_VERSION,
  XIAOMI_FLASH_DIALECT_VERSION,
  XIAOMI_FLASH_PARSER_VERSION,
  XIAOMI_SEMANTIC_DIFF_VERSION,
  XIAOMI_TGZ_INSPECTOR_VERSION
} from '../services/archiveProcessingVersions'

const DATABASE_NAME = 'xiaomi-rom-analysis'
const DATABASE_VERSION = 1
const STORE_NAME = 'records'

export interface ArchiveInspectionCacheRecord {
  kind: 'archive-inspection'
  key: string
  provisionalKey: string
  schemaVersion: number
  inspectorVersion: string
  parserVersion: string
  dialectVersion: string
  semanticDiffVersion: string
  filename: string
  size: number
  lastModified: number
  calculatedMd5: string
  calculatedSha256: string | null
  archiveInspectionHash: string
  inspection: XiaomiPackageInspection
  plans: XiaomiFlashPlan[]
  scriptHashes: Record<string, string>
  inspectedAt: string
}

export interface ScriptParseCacheRecord {
  kind: 'script-parse'
  key: string
  scriptHash: string
  parserVersion: string
  dialectVersion: string
  plan: XiaomiFlashPlan
}

export interface SemanticDiffCacheRecord {
  kind: 'semantic-diff'
  key: string
  batchPlanHash: string
  shellPlanHash: string
  semanticDiffVersion: string
  value: unknown
}

export type RomAnalysisCacheRecord =
  | ArchiveInspectionCacheRecord
  | ScriptParseCacheRecord
  | SemanticDiffCacheRecord

export interface RomAnalysisCacheDatabase {
  get(key: string): Promise<unknown>
  put(key: string, value: RomAnalysisCacheRecord): Promise<void>
  delete(key: string): Promise<void>
  clear(): Promise<void>
}

export function createProvisionalArchiveCacheKey(
  file: Pick<File, 'name' | 'size' | 'lastModified'>
) {
  return `provisional:${file.name}:${file.size}:${file.lastModified}`
}

export function createArchiveCacheKey(hash: string, size: number): string {
  return `archive:${ROM_ANALYSIS_SCHEMA_VERSION}:${XIAOMI_TGZ_INSPECTOR_VERSION}:${hash}:${size}`
}

export function createScriptParseCacheKey(scriptHash: string): string {
  return `script:${scriptHash}:${XIAOMI_FLASH_PARSER_VERSION}:${XIAOMI_FLASH_DIALECT_VERSION}`
}

export function createSemanticDiffCacheKey(batchPlanHash: string, shellPlanHash: string): string {
  return `diff:${batchPlanHash}:${shellPlanHash}:${XIAOMI_SEMANTIC_DIFF_VERSION}`
}

function isArchiveRecord(value: unknown): value is ArchiveInspectionCacheRecord {
  if (!value || typeof value !== 'object') return false
  const record = value as Partial<ArchiveInspectionCacheRecord>
  return (
    record.kind === 'archive-inspection' &&
    typeof record.key === 'string' &&
    typeof record.provisionalKey === 'string' &&
    record.schemaVersion === ROM_ANALYSIS_SCHEMA_VERSION &&
    record.inspectorVersion === XIAOMI_TGZ_INSPECTOR_VERSION &&
    record.parserVersion === XIAOMI_FLASH_PARSER_VERSION &&
    record.dialectVersion === XIAOMI_FLASH_DIALECT_VERSION &&
    record.semanticDiffVersion === XIAOMI_SEMANTIC_DIFF_VERSION &&
    typeof record.calculatedMd5 === 'string' &&
    typeof record.archiveInspectionHash === 'string' &&
    Boolean(record.inspection) &&
    Array.isArray(record.plans)
  )
}

function isScriptRecord(value: unknown): value is ScriptParseCacheRecord {
  if (!value || typeof value !== 'object') return false
  const record = value as Partial<ScriptParseCacheRecord>
  return (
    record.kind === 'script-parse' &&
    typeof record.scriptHash === 'string' &&
    record.parserVersion === XIAOMI_FLASH_PARSER_VERSION &&
    record.dialectVersion === XIAOMI_FLASH_DIALECT_VERSION &&
    Boolean(record.plan)
  )
}

function isSemanticDiffRecord(value: unknown): value is SemanticDiffCacheRecord {
  if (!value || typeof value !== 'object') return false
  const record = value as Partial<SemanticDiffCacheRecord>
  return (
    record.kind === 'semantic-diff' &&
    typeof record.batchPlanHash === 'string' &&
    typeof record.shellPlanHash === 'string' &&
    record.semanticDiffVersion === XIAOMI_SEMANTIC_DIFF_VERSION
  )
}

export class BrowserIndexedDbRomAnalysisCacheDatabase implements RomAnalysisCacheDatabase {
  private databasePromise: Promise<IDBDatabase> | null = null

  private open(): Promise<IDBDatabase> {
    if (typeof indexedDB === 'undefined') return Promise.reject(new Error('IndexedDB unavailable'))
    this.databasePromise ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION)
      request.onupgradeneeded = () => {
        const database = request.result
        if (!database.objectStoreNames.contains(STORE_NAME)) database.createObjectStore(STORE_NAME)
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error ?? new Error('IndexedDB open failed'))
    })
    return this.databasePromise
  }

  private async transaction<T>(
    mode: IDBTransactionMode,
    action: (store: IDBObjectStore) => IDBRequest<T>
  ): Promise<T> {
    const database = await this.open()
    return new Promise((resolve, reject) => {
      const request = action(database.transaction(STORE_NAME, mode).objectStore(STORE_NAME))
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error ?? new Error('IndexedDB operation failed'))
    })
  }

  get(key: string): Promise<unknown> {
    return this.transaction('readonly', (store) => store.get(key))
  }

  async put(key: string, value: RomAnalysisCacheRecord): Promise<void> {
    await this.transaction('readwrite', (store) => store.put(value, key))
  }

  async delete(key: string): Promise<void> {
    await this.transaction('readwrite', (store) => store.delete(key))
  }

  async clear(): Promise<void> {
    await this.transaction('readwrite', (store) => store.clear())
  }
}

export class RomAnalysisCacheService {
  private readonly database: RomAnalysisCacheDatabase

  constructor(database: RomAnalysisCacheDatabase = new BrowserIndexedDbRomAnalysisCacheDatabase()) {
    this.database = database
  }

  async getProvisional(file: Pick<File, 'name' | 'size' | 'lastModified'>) {
    return this.getArchive(createProvisionalArchiveCacheKey(file))
  }

  async getArchive(key: string): Promise<ArchiveInspectionCacheRecord | null> {
    try {
      const value = await this.database.get(key)
      if (value === undefined) return null
      if (!isArchiveRecord(value)) {
        await this.database.delete(key).catch(() => undefined)
        return null
      }
      return value
    } catch {
      return null
    }
  }

  async putArchive(
    file: Pick<File, 'name' | 'size' | 'lastModified'>,
    value: Omit<
      ArchiveInspectionCacheRecord,
      | 'kind'
      | 'key'
      | 'provisionalKey'
      | 'schemaVersion'
      | 'inspectorVersion'
      | 'parserVersion'
      | 'dialectVersion'
      | 'semanticDiffVersion'
      | 'filename'
      | 'size'
      | 'lastModified'
    >
  ): Promise<void> {
    const key = createArchiveCacheKey(value.calculatedMd5, file.size)
    const provisionalKey = createProvisionalArchiveCacheKey(file)
    const record: ArchiveInspectionCacheRecord = {
      kind: 'archive-inspection',
      key,
      provisionalKey,
      schemaVersion: ROM_ANALYSIS_SCHEMA_VERSION,
      inspectorVersion: XIAOMI_TGZ_INSPECTOR_VERSION,
      parserVersion: XIAOMI_FLASH_PARSER_VERSION,
      dialectVersion: XIAOMI_FLASH_DIALECT_VERSION,
      semanticDiffVersion: XIAOMI_SEMANTIC_DIFF_VERSION,
      filename: file.name,
      size: file.size,
      lastModified: file.lastModified,
      ...value
    }
    try {
      await this.database.put(key, record)
      await this.database.put(provisionalKey, record)
    } catch {
      // Quota, corruption, and private-mode failures degrade to an uncached flow.
    }
  }

  async getScriptParse(scriptHash: string): Promise<XiaomiFlashPlan | null> {
    const key = createScriptParseCacheKey(scriptHash)
    try {
      const value = await this.database.get(key)
      if (!isScriptRecord(value)) return null
      return value.plan
    } catch {
      return null
    }
  }

  async putScriptParse(scriptHash: string, plan: XiaomiFlashPlan): Promise<void> {
    const key = createScriptParseCacheKey(scriptHash)
    try {
      await this.database.put(key, {
        kind: 'script-parse',
        key,
        scriptHash,
        parserVersion: XIAOMI_FLASH_PARSER_VERSION,
        dialectVersion: XIAOMI_FLASH_DIALECT_VERSION,
        plan
      })
    } catch {
      // Continue without the parse cache.
    }
  }

  async getSemanticDiff(batchPlanHash: string, shellPlanHash: string): Promise<unknown> {
    const key = createSemanticDiffCacheKey(batchPlanHash, shellPlanHash)
    try {
      const value = await this.database.get(key)
      return isSemanticDiffRecord(value) ? value.value : null
    } catch {
      return null
    }
  }

  async putSemanticDiff(
    batchPlanHash: string,
    shellPlanHash: string,
    value: unknown
  ): Promise<void> {
    const key = createSemanticDiffCacheKey(batchPlanHash, shellPlanHash)
    try {
      await this.database.put(key, {
        kind: 'semantic-diff',
        key,
        batchPlanHash,
        shellPlanHash,
        semanticDiffVersion: XIAOMI_SEMANTIC_DIFF_VERSION,
        value
      })
    } catch {
      // Continue without the semantic-diff cache.
    }
  }

  async discardProvisional(file: Pick<File, 'name' | 'size' | 'lastModified'>): Promise<void> {
    try {
      await this.database.delete(createProvisionalArchiveCacheKey(file))
    } catch {
      // Cache failures must never block local archive analysis.
    }
  }

  async clear(): Promise<void> {
    try {
      await this.database.clear()
    } catch {
      // The caller can continue without a cache.
    }
  }
}
