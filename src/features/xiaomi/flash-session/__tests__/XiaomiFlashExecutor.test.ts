import { describe, expect, it, vi } from 'vitest'

import type { ResolvedXiaomiFlashPlan } from '../../flash-plan/types'
import { XiaomiFlashExecutionError, XiaomiFlashExecutor } from '../services/XiaomiFlashExecutor'
import { MockFastbootTransport } from './mockFastbootTransport'

function plan(): ResolvedXiaomiFlashPlan {
  return {
    mode: 'clean-all-and-lock',
    policyMode: 'strict',
    canonicalScript: 'sea/flash_all_lock.bat',
    operations: [
      { type: 'flash', partition: 'boot', archivePath: 'images/boot.img' },
      { type: 'erase', partition: 'metadata' },
      { type: 'set-active', slot: 'a' },
      { type: 'reboot', target: 'bootloader' },
      { type: 'flash', partition: 'vendor_boot', archivePath: 'images/vendor_boot.img' },
      { type: 'lock-bootloader', command: 'flashing lock' },
      { type: 'reboot', target: 'system' }
    ],
    referencedFiles: ['images/boot.img', 'images/vendor_boot.img'],
    expectedProducts: ['sea'],
    resolvedVariables: { product: 'sea', anti: '0', crc: null },
    resolutionHash: 'fixture-hash',
    resolvedAt: new Date(0).toISOString()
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

    await executor.executeLock(transport, { type: 'lock-bootloader', command: 'flashing lock' }, 5)

    expect(transport.calls).toEqual(['lock:flashing lock'])
    await executor.executePostLock(transport, plan())
    expect(transport.calls).toEqual(['lock:flashing lock', 'reboot:system'])
    await expect(
      executor.executeLock(transport, { type: 'lock-bootloader', command: 'oem unlock' }, 5)
    ).rejects.toBeInstanceOf(XiaomiFlashExecutionError)
  })

  it('keeps literal flashing lock variants in the separate lock phase', async () => {
    const transport = new MockFastbootTransport()
    const executor = new XiaomiFlashExecutor()
    const operation = {
      type: 'fastboot-command' as const,
      namespace: 'flashing' as const,
      command: 'lock_critical',
      args: [],
      rawCommand: 'flashing lock_critical',
      risk: 'bootloader-lock' as const,
      sourceScript: 'sea/flash_all_lock.bat',
      sourceLine: 20
    }

    await executor.executeLock(transport, operation, 5)

    expect(transport.calls).toEqual(['flashing lock_critical'])
  })

  it('executes a typed literal OEM operation and stops on failure', async () => {
    const transport = new MockFastbootTransport()
    const capturedLogs: Array<{ sourceScript: string | null; sourceLine: number | null }> = []
    const vendorPlan: ResolvedXiaomiFlashPlan = {
      ...plan(),
      mode: 'clean-all',
      operations: [
        {
          type: 'fastboot-command',
          namespace: 'oem',
          command: 'vendor-action',
          args: ['1'],
          rawCommand: 'oem vendor-action 1',
          risk: 'opaque-vendor',
          sourceScript: 'sea/flash_all.bat',
          sourceLine: 20
        },
        { type: 'reboot', target: 'system' }
      ]
    }

    await new XiaomiFlashExecutor().executeMain(transport, vendorPlan, files, {
      onLog: (entry) => capturedLogs.push(entry)
    })
    expect(transport.calls).toEqual(['oem vendor-action 1', 'reboot:system'])
    expect(capturedLogs[0]).toMatchObject({ sourceScript: 'sea/flash_all.bat', sourceLine: 20 })

    transport.calls.length = 0
    transport.failOn = 'oem vendor-action 1'
    await expect(
      new XiaomiFlashExecutor().executeMain(transport, vendorPlan, files)
    ).rejects.toBeInstanceOf(XiaomiFlashExecutionError)
    expect(transport.calls).toEqual(['oem vendor-action 1'])
  })
})
