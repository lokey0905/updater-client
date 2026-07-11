import { describe, expect, it, vi } from 'vitest'

import type { XiaomiFlashPlan } from '../../flash-plan/types'
import { XiaomiFlashExecutionError, XiaomiFlashExecutor } from '../services/XiaomiFlashExecutor'
import { MockFastbootTransport } from './mockFastbootTransport'

function plan(): XiaomiFlashPlan {
  return {
    mode: 'clean-all-and-lock',
    sourceScript: 'sea/flash_all_lock.bat',
    operations: [
      { type: 'assert-product', allowedProducts: ['sea'] },
      { type: 'flash', partition: 'boot', archivePath: 'images/boot.img' },
      { type: 'erase', partition: 'metadata' },
      { type: 'set-active', slot: 'a' },
      { type: 'reboot', target: 'bootloader' },
      { type: 'flash', partition: 'vendor_boot', archivePath: 'images/vendor_boot.img' },
      { type: 'lock-bootloader', command: 'flashing lock' },
      { type: 'reboot', target: 'system' }
    ],
    referencedFiles: ['images/boot.img', 'images/vendor_boot.img'],
    missingFiles: [],
    unsupportedLines: [],
    ignoredLines: [],
    expectedProducts: ['sea'],
    effects: {
      wipesUserdata: false,
      wipesMetadata: true,
      locksBootloader: true,
      changesSlot: true,
      requiresFastbootd: false,
      flashesCriticalPartitions: true
    },
    executable: true
  }
}

const files = new Map([
  ['images/boot.img', new File([], 'boot.img')],
  ['images/vendor_boot.img', new File([], 'vendor_boot.img')]
])

describe('XiaomiFlashExecutor', () => {
  it('executes operations in script order and leaves lock out of the main flow', async () => {
    const transport = new MockFastbootTransport()
    const reconnect = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)

    await new XiaomiFlashExecutor().executeMain(transport, plan(), files, {
      onReconnectRequired: reconnect
    })

    expect(transport.calls).toEqual([
      'flash:boot',
      'erase:metadata',
      'set-active:a',
      'reboot:bootloader',
      'flash:vendor_boot'
    ])
    expect(reconnect).toHaveBeenCalledWith('bootloader')
    expect(transport.calls.some((call) => call.startsWith('lock:'))).toBe(false)
  })

  it('stops immediately after the first failure without rebooting or locking', async () => {
    const transport = new MockFastbootTransport()
    transport.failOn = 'erase:metadata'

    await expect(
      new XiaomiFlashExecutor().executeMain(transport, plan(), files)
    ).rejects.toBeInstanceOf(XiaomiFlashExecutionError)

    expect(transport.calls).toEqual(['flash:boot', 'erase:metadata'])
  })

  it('executes an allowlisted lock only through the separate lock method', async () => {
    const transport = new MockFastbootTransport()
    const executor = new XiaomiFlashExecutor()

    await executor.executeLock(transport, { type: 'lock-bootloader', command: 'flashing lock' }, 6)

    expect(transport.calls).toEqual(['lock:flashing lock'])
    await executor.executePostLock(transport, plan())
    expect(transport.calls).toEqual(['lock:flashing lock', 'reboot:system'])
    await expect(
      executor.executeLock(transport, { type: 'lock-bootloader', command: 'oem unlock' }, 6)
    ).rejects.toBeInstanceOf(XiaomiFlashExecutionError)
  })
})
