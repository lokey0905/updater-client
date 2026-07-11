import { describe, expect, it } from 'vitest'

import type { XiaomiFlashPlan } from '../../flash-plan/types'
import { XiaomiFastbootPreflightService } from '../services/XiaomiFastbootPreflightService'
import { MockFastbootTransport } from './mockFastbootTransport'

function plan(): XiaomiFlashPlan {
  return {
    mode: 'clean-all',
    sourceScript: 'sea/flash_all.bat',
    operations: [
      { type: 'assert-product', allowedProducts: ['sea'] },
      { type: 'flash', partition: 'boot', archivePath: 'images/boot.img' }
    ],
    referencedFiles: ['images/boot.img'],
    missingFiles: [],
    unsupportedLines: [],
    ignoredLines: [],
    expectedProducts: ['sea'],
    effects: {
      wipesUserdata: false,
      wipesMetadata: false,
      locksBootloader: false,
      changesSlot: false,
      requiresFastbootd: false,
      flashesCriticalPartitions: true
    },
    executable: true
  }
}

describe('XiaomiFastbootPreflightService', () => {
  it('passes only when product, unlock, MD5, plan, and extracted files are valid', async () => {
    const transport = new MockFastbootTransport()
    const result = await new XiaomiFastbootPreflightService().inspect(
      transport,
      plan(),
      new Map([['images/boot.img', new File([new Uint8Array([1])], 'boot.img')]]),
      true
    )

    expect(result.passed).toBe(true)
    expect(result.identity.variables['max-download-size']).toBe('0x10000000')
  })

  it('blocks a product mismatch', async () => {
    const transport = new MockFastbootTransport()
    transport.variables.set('product', 'sunstone')

    const result = await new XiaomiFastbootPreflightService().inspect(
      transport,
      plan(),
      new Map([['images/boot.img', new File([], 'boot.img')]]),
      true
    )

    expect(result.passed).toBe(false)
    expect(result.issues).toContainEqual(expect.objectContaining({ code: 'product-mismatch' }))
  })

  it('blocks locked and unknown bootloader states', async () => {
    const service = new XiaomiFastbootPreflightService()
    const locked = new MockFastbootTransport()
    locked.variables.set('unlocked', 'no')
    const unknown = new MockFastbootTransport()
    unknown.variables.set('unlocked', null)
    const files = new Map([['images/boot.img', new File([], 'boot.img')]])

    const lockedResult = await service.inspect(locked, plan(), files, true)
    const unknownResult = await service.inspect(unknown, plan(), files, true)

    expect(lockedResult.issues).toContainEqual(
      expect.objectContaining({ code: 'bootloader-locked' })
    )
    expect(unknownResult.issues).toContainEqual(
      expect.objectContaining({ code: 'bootloader-state-unknown' })
    )
  })

  it('blocks unverified TGZ and missing extracted images', async () => {
    const result = await new XiaomiFastbootPreflightService().inspect(
      new MockFastbootTransport(),
      plan(),
      new Map(),
      false
    )

    expect(result.passed).toBe(false)
    expect(result.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(['md5-not-verified', 'missing-files'])
    )
  })

  it('blocks format and wipe until their real-device semantics are verified', async () => {
    const unsafePlan = plan()
    unsafePlan.operations.push({ type: 'format', partition: 'userdata' }, { type: 'wipe' })

    const result = await new XiaomiFastbootPreflightService().inspect(
      new MockFastbootTransport(),
      unsafePlan,
      new Map([['images/boot.img', new File([], 'boot.img')]]),
      true
    )

    expect(result.passed).toBe(false)
    expect(result.issues).toContainEqual(
      expect.objectContaining({ code: 'unverified-write-semantics' })
    )
  })
})
