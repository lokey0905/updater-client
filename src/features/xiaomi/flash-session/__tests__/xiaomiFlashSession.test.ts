import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'

import type { XiaomiFlashPlan } from '../../flash-plan/types'
import {
  XiaomiImageExtractor,
  type XiaomiExtractionDirectoryHandle
} from '../../package/services/XiaomiImageExtractor'
import type { XiaomiPackageInspection } from '../../package/types'
import { XiaomiFastbootPreflightService } from '../services/XiaomiFastbootPreflightService'
import { XiaomiFlashExecutor } from '../services/XiaomiFlashExecutor'
import { XiaomiFlashRuntimeSession } from '../services/XiaomiFlashRuntimeSession'
import { XiaomiLocalTgzVerifier } from '../services/XiaomiLocalTgzVerifier'
import { createXiaomiFlashSessionStore } from '../stores/xiaomiFlashSession'
import { MockFastbootTransport } from './mockFastbootTransport'

class FakeVerifier extends XiaomiLocalTgzVerifier {
  override verify(_file: File, expectedMd5: string): Promise<string> {
    return Promise.resolve(expectedMd5.toLowerCase())
  }
}

class FakeExtractor extends XiaomiImageExtractor {
  override extract() {
    return Promise.resolve({
      files: new Map([['images/boot.img', new File([], 'boot.img')]]),
      extractedAt: new Date(0).toISOString()
    })
  }
}

function plan(): XiaomiFlashPlan {
  return {
    mode: 'clean-all-and-lock',
    sourceScript: 'sea/flash_all_lock.bat',
    operations: [
      { type: 'assert-product', allowedProducts: ['sea'] },
      { type: 'flash', partition: 'boot', archivePath: 'images/boot.img' },
      { type: 'lock-bootloader', command: 'flashing lock' }
    ],
    referencedFiles: ['images/boot.img'],
    missingFiles: [],
    unsupportedLines: [],
    ignoredLines: [],
    expectedProducts: ['sea'],
    effects: {
      wipesUserdata: false,
      wipesMetadata: false,
      locksBootloader: true,
      changesSlot: false,
      requiresFastbootd: false,
      flashesCriticalPartitions: true
    },
    executable: true
  }
}

const inspection: XiaomiPackageInspection = {
  filename: 'sea.tgz',
  entries: [{ path: 'sea/images/boot.img', size: 0, type: 'file' }],
  scripts: [],
  totalUncompressedBytes: 0,
  inspectedAt: new Date(0).toISOString()
}

const unusedDirectory = {} as XiaomiExtractionDirectoryHandle

describe('xiaomiFlashSession store', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('requires a second codename confirmation before executing lock', async () => {
    const transport = new MockFastbootTransport()
    const useStore = createXiaomiFlashSessionStore(
      {
        runtime: new XiaomiFlashRuntimeSession(transport),
        preflight: new XiaomiFastbootPreflightService(),
        executor: new XiaomiFlashExecutor(),
        extractor: new FakeExtractor(),
        verifier: new FakeVerifier()
      },
      'flash-session-lock-test'
    )
    const store = useStore()
    const selectedPlan = plan()

    await store.verifyPackage(new File([], 'sea.tgz'), '11111111111111111111111111111111', 'sea')
    await store.extractImages(inspection, selectedPlan, unusedDirectory)
    await store.connectAndPreflight()
    await store.startFlashing()

    expect(store.state).toBe('awaiting-lock-confirmation')
    expect(transport.calls).not.toContain('lock:flashing lock')

    await store.confirmBootloaderLock('wrong', true)
    expect(transport.calls).not.toContain('lock:flashing lock')

    await store.confirmBootloaderLock('sea', true)
    expect(store.state).toBe('completed')
    expect(transport.calls).toContain('lock:flashing lock')
    expect(await store.exportLogs(false).text()).not.toContain('serial')
  })

  it('never executes lock after a main operation fails', async () => {
    const transport = new MockFastbootTransport()
    transport.failOn = 'flash:boot'
    const useStore = createXiaomiFlashSessionStore(
      {
        runtime: new XiaomiFlashRuntimeSession(transport),
        preflight: new XiaomiFastbootPreflightService(),
        executor: new XiaomiFlashExecutor(),
        extractor: new FakeExtractor(),
        verifier: new FakeVerifier()
      },
      'flash-session-failure-test'
    )
    const store = useStore()

    await store.verifyPackage(new File([], 'sea.tgz'), '11111111111111111111111111111111', 'sea')
    await store.extractImages(inspection, plan(), unusedDirectory)
    await store.connectAndPreflight()
    await store.startFlashing()

    expect(store.state).toBe('failed')
    expect(transport.calls.some((call) => call.startsWith('lock:'))).toBe(false)
  })
})
