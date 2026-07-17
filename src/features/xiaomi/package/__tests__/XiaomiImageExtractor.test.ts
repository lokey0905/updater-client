import { describe, expect, it } from 'vitest'

import type { XiaomiFlashPlan } from '../../flash-plan/types'
import {
  XiaomiImageExtractor,
  type XiaomiExtractionDirectoryHandle,
  type XiaomiExtractionFileHandle
} from '../services/XiaomiImageExtractor'
import type { XiaomiPackageInspection } from '../types'
import { chunkedStream, createTar } from './tarTestUtils'

class MemoryFileHandle implements XiaomiExtractionFileHandle {
  readonly chunks: Uint8Array[] = []
  readonly name: string

  constructor(name: string) {
    this.name = name
  }

  createWritable() {
    return Promise.resolve({
      write: (chunk: Uint8Array) => {
        this.chunks.push(chunk.slice())
        return Promise.resolve()
      },
      close: () => Promise.resolve(),
      abort: () => {
        this.chunks.length = 0
        return Promise.resolve()
      }
    })
  }

  getFile(): Promise<File> {
    return Promise.resolve(
      new File(
        this.chunks.map((chunk) => new Uint8Array(chunk)),
        this.name
      )
    )
  }
}

class MemoryDirectoryHandle implements XiaomiExtractionDirectoryHandle {
  readonly directories = new Map<string, MemoryDirectoryHandle>()
  readonly files = new Map<string, MemoryFileHandle>()

  getDirectoryHandle(name: string): Promise<MemoryDirectoryHandle> {
    let directory = this.directories.get(name)
    if (!directory) {
      directory = new MemoryDirectoryHandle()
      this.directories.set(name, directory)
    }
    return Promise.resolve(directory)
  }

  getFileHandle(name: string): Promise<MemoryFileHandle> {
    let file = this.files.get(name)
    if (!file) {
      file = new MemoryFileHandle(name)
      this.files.set(name, file)
    }
    return Promise.resolve(file)
  }

  removeEntry(name: string): Promise<void> {
    this.files.delete(name)
    return Promise.resolve()
  }
}

function plan(): XiaomiFlashPlan {
  return {
    mode: 'clean-all',
    policyMode: 'strict',
    canonicalScript: 'sea_global_images/flash_all.bat',
    sourceScript: 'sea_global_images/flash_all.bat',
    shellScript: null,
    operations: [
      { type: 'flash', partition: 'boot', archivePath: 'images/boot.img' },
      { type: 'flash', partition: 'vbmeta', archivePath: 'images/vbmeta.img' }
    ],
    referencedFiles: ['images/boot.img', 'images/vbmeta.img'],
    missingFiles: [],
    issues: [],
    vendorCommandWarnings: [],
    unsupportedLines: [],
    ignoredLines: [],
    expectedProducts: ['sea'],
    shellDiff: {
      onlyInBatch: [],
      onlyInShell: [],
      reordered: [],
      conflicting: [],
      assertionDifferences: [],
      conditionalDifferences: [],
      warnings: [],
      hasDifferences: false,
      severity: 'none'
    },
    effects: {
      wipesUserdata: false,
      wipesMetadata: false,
      locksBootloader: false,
      changesSlot: false,
      requiresFastbootd: false,
      flashesCriticalPartitions: true,
      containsVendorCommands: false
    },
    executable: true,
    compatibilityCandidate: false
  }
}

describe('XiaomiImageExtractor', () => {
  it('streams one TAR pass and writes only files referenced by the selected plan', async () => {
    const archive = createTar([
      { name: 'sea_global_images/flash_all.bat', content: 'fastboot flash boot images/boot.img' },
      { name: 'sea_global_images/images/boot.img', content: new Uint8Array([1, 2, 3]) },
      { name: 'sea_global_images/images/vbmeta.img', content: new Uint8Array([4, 5]) },
      { name: 'sea_global_images/images/super.img', content: new Uint8Array(1024 * 1024) }
    ])
    const inspection: XiaomiPackageInspection = {
      filename: 'sea.tgz',
      entries: [
        { path: 'sea_global_images/flash_all.bat', size: 41, type: 'file' },
        { path: 'sea_global_images/images/boot.img', size: 3, type: 'file' },
        { path: 'sea_global_images/images/vbmeta.img', size: 2, type: 'file' },
        { path: 'sea_global_images/images/super.img', size: 1024 * 1024, type: 'file' }
      ],
      scripts: [],
      antiRollback: null,
      totalUncompressedBytes: 1024 * 1024 + 46,
      inspectedAt: new Date(0).toISOString()
    }
    const directory = new MemoryDirectoryHandle()

    const result = await new XiaomiImageExtractor().extractTarStream(
      chunkedStream(archive, 97),
      inspection,
      plan(),
      directory
    )

    expect([...result.files.keys()]).toEqual(['images/boot.img', 'images/vbmeta.img'])
    expect(await result.files.get('images/boot.img')?.arrayBuffer()).toEqual(
      new Uint8Array([1, 2, 3]).buffer
    )
    expect(directory.directories.get('images')?.files.has('super.img')).toBe(false)
    expect(result.sources.get('images/boot.img')?.size).toBe(3)
  })

  it('hard-blocks an inventory size mismatch before an image can be used', async () => {
    const archive = createTar([
      { name: 'sea_global_images/images/boot.img', content: new Uint8Array([1, 2, 3]) },
      { name: 'sea_global_images/images/vbmeta.img', content: new Uint8Array([4, 5]) }
    ])
    const inspection: XiaomiPackageInspection = {
      filename: 'sea.tgz',
      entries: [
        { path: 'sea_global_images/images/boot.img', size: 4, type: 'file' },
        { path: 'sea_global_images/images/vbmeta.img', size: 2, type: 'file' }
      ],
      scripts: [],
      antiRollback: null,
      totalUncompressedBytes: 6,
      inspectedAt: new Date(0).toISOString()
    }

    await expect(
      new XiaomiImageExtractor().extractTarStream(
        chunkedStream(archive, 97),
        inspection,
        plan(),
        new MemoryDirectoryHandle()
      )
    ).rejects.toThrow('inventory')
  })

  it('cleans extracted temporary files when the scan is cancelled', async () => {
    const archive = createTar([
      {
        name: 'sea_global_images/images/boot.img',
        content: new Uint8Array(4096).fill(1)
      },
      { name: 'sea_global_images/images/vbmeta.img', content: new Uint8Array([4, 5]) }
    ])
    const inspection: XiaomiPackageInspection = {
      filename: 'sea.tgz',
      entries: [
        { path: 'sea_global_images/images/boot.img', size: 4096, type: 'file' },
        { path: 'sea_global_images/images/vbmeta.img', size: 2, type: 'file' }
      ],
      scripts: [],
      antiRollback: null,
      totalUncompressedBytes: 4098,
      inspectedAt: new Date(0).toISOString()
    }
    const controller = new AbortController()
    const directory = new MemoryDirectoryHandle()
    await expect(
      new XiaomiImageExtractor().extractTarStream(
        chunkedStream(archive, 97),
        inspection,
        plan(),
        directory,
        {
          signal: controller.signal,
          onProgress: () => controller.abort()
        }
      )
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(directory.directories.get('images')?.files.size ?? 0).toBe(0)
  })
})
