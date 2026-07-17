import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { FileHashService } from '@/core/download/FileHashService'

import type { XiaomiFlashPlan } from '../../flash-plan/types'
import {
  createArchiveCacheKey,
  createProvisionalArchiveCacheKey,
  RomAnalysisCacheService,
  type RomAnalysisCacheDatabase,
  type RomAnalysisCacheRecord
} from '../cache/RomAnalysisCache'
import { createXiaomiPackageInspectionStore } from '../stores/xiaomiPackageInspection'

class MemoryDatabase implements RomAnalysisCacheDatabase {
  readonly values = new Map<string, unknown>()
  get(key: string): Promise<unknown> {
    return Promise.resolve(this.values.get(key))
  }
  put(key: string, value: RomAnalysisCacheRecord): Promise<void> {
    this.values.set(key, structuredClone(value))
    return Promise.resolve()
  }
  delete(key: string): Promise<void> {
    this.values.delete(key)
    return Promise.resolve()
  }
  clear(): Promise<void> {
    this.values.clear()
    return Promise.resolve()
  }
}

const plan = { mode: 'clean-all', executable: true } as XiaomiFlashPlan

function cacheValue(md5 = 'a'.repeat(32)) {
  return {
    calculatedMd5: md5,
    calculatedSha256: 'b'.repeat(64),
    archiveInspectionHash: 'c'.repeat(64),
    inspection: {
      filename: 'opal.tgz',
      entries: [],
      scripts: [],
      antiRollback: null,
      totalUncompressedBytes: 0,
      inspectedAt: '2026-01-01T00:00:00.000Z'
    },
    plans: [plan],
    scriptHashes: { 'flash_all.bat': 'd'.repeat(64) },
    inspectedAt: '2026-01-01T00:00:00.000Z'
  }
}

describe('RomAnalysisCacheService', () => {
  beforeEach(() => setActivePinia(createPinia()))
  it('stores the full-hash key and provisional preview key', async () => {
    const database = new MemoryDatabase()
    const cache = new RomAnalysisCacheService(database)
    const file = new File(['tgz'], 'opal.tgz', { lastModified: 123 })

    await cache.putArchive(file, cacheValue())

    expect(await cache.getArchive(createArchiveCacheKey('a'.repeat(32), file.size))).not.toBeNull()
    expect(await cache.getProvisional(file)).toMatchObject({ plans: [plan] })
  })

  it('invalidates records when parser or inspector versions are stale', async () => {
    const database = new MemoryDatabase()
    const cache = new RomAnalysisCacheService(database)
    const file = new File(['tgz'], 'opal.tgz', { lastModified: 123 })
    const key = createProvisionalArchiveCacheKey(file)
    database.values.set(key, {
      ...cacheValue(),
      kind: 'archive-inspection',
      key,
      provisionalKey: key,
      schemaVersion: 1,
      inspectorVersion: 'stale',
      parserVersion: 'stale'
    })

    expect(await cache.getProvisional(file)).toBeNull()
    expect(database.values.has(key)).toBe(false)
  })

  it('falls back to an uncached flow on corruption, quota, or IndexedDB errors', async () => {
    const database: RomAnalysisCacheDatabase = {
      get: vi.fn().mockRejectedValue(new Error('corrupt')),
      put: vi.fn().mockRejectedValue(new Error('quota')),
      delete: vi.fn().mockRejectedValue(new Error('corrupt')),
      clear: vi.fn().mockRejectedValue(new Error('private mode'))
    }
    const cache = new RomAnalysisCacheService(database)
    const file = new File(['tgz'], 'opal.tgz')

    await expect(cache.getProvisional(file)).resolves.toBeNull()
    await expect(cache.putArchive(file, cacheValue())).resolves.toBeUndefined()
    await expect(cache.clear()).resolves.toBeUndefined()
  })

  it('persists parsed plans but has no ResolvedFlashPlan store', async () => {
    const database = new MemoryDatabase()
    const cache = new RomAnalysisCacheService(database)
    const file = new File(['tgz'], 'opal.tgz')
    await cache.putArchive(file, cacheValue())

    const record = await cache.getProvisional(file)
    expect(record?.plans).toEqual([plan])
    expect(record).not.toHaveProperty('resolvedPlan')
  })

  it('uses versioned script and semantic-diff cache layers', async () => {
    const database = new MemoryDatabase()
    const cache = new RomAnalysisCacheService(database)

    await cache.putScriptParse('batch-hash', plan)
    await cache.putSemanticDiff('batch-plan-hash', 'shell-plan-hash', { severity: 'warning' })

    await expect(cache.getScriptParse('batch-hash')).resolves.toEqual(plan)
    await expect(cache.getScriptParse('other-hash')).resolves.toBeNull()
    await expect(cache.getSemanticDiff('batch-plan-hash', 'shell-plan-hash')).resolves.toEqual({
      severity: 'warning'
    })
  })

  it('reuses a full-hash-validated inspection without scanning the TGZ again', async () => {
    const database = new MemoryDatabase()
    const cache = new RomAnalysisCacheService(database)
    const file = new File(['tgz'], 'opal.tgz', { lastModified: 123 })
    await cache.putArchive(file, cacheValue())
    const process = vi.fn()
    const hashService: FileHashService = {
      calculate: vi.fn().mockResolvedValue({ md5: 'a'.repeat(32), sha256: 'b'.repeat(64) })
    }
    const store = createXiaomiPackageInspectionStore(
      { process },
      'cache-hit-store',
      cache,
      hashService
    )()

    await store.inspect(file, { expectedSizeBytes: file.size })

    expect(process).not.toHaveBeenCalled()
    expect(store.status).toBe('ready')
    expect(store.scriptsStatus).toBe('loaded-from-cache')
    expect(store.plans).toEqual([plan])
  })

  it('discards a provisional preview and reparses after a full hash mismatch', async () => {
    const database = new MemoryDatabase()
    const cache = new RomAnalysisCacheService(database)
    const file = new File(['tgz'], 'opal.tgz', { lastModified: 123 })
    await cache.putArchive(file, cacheValue())
    const process = vi.fn().mockRejectedValue(new Error('reparse attempted'))
    const hashService: FileHashService = {
      calculate: vi.fn().mockResolvedValue({ md5: 'e'.repeat(32), sha256: 'f'.repeat(64) })
    }
    const store = createXiaomiPackageInspectionStore(
      { process },
      'cache-mismatch-store',
      cache,
      hashService
    )()

    await store.inspect(file, { expectedSizeBytes: file.size })

    expect(process).toHaveBeenCalledOnce()
    expect(await cache.getProvisional(file)).toBeNull()
    expect(store.status).toBe('error')
  })
})
