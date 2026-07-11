import { describe, expect, it } from 'vitest'

import type { XiaomiPackageInspection } from '../../package/types'
import { XiaomiBatchParser } from '../parsers/XiaomiBatchParser'
import {
  normalizeXiaomiArchivePath,
  parseXiaomiScriptLines
} from '../parsers/normalizeFlashOperation'
import { XiaomiShellParser } from '../parsers/XiaomiShellParser'
import { XiaomiFlashPlanService } from '../services/XiaomiFlashPlanService'

const batchScript = `@echo off
fastboot %* getvar product 2>&1 | findstr /r /c:"^product: *sea" || exit /B 1
fastboot %* flash boot %~dp0images\\boot.img || echo Flash failed && exit /B 1
fastboot %* erase metadata
fastboot %* -w
fastboot %* set_active a
fastboot %* reboot fastboot
`

const shellScript = `#!/bin/sh
fastboot "$@" getvar product 2>&1 | grep "^product: *sea"
fastboot "$@" flash boot ./images/boot.img || exit 1
fastboot "$@" erase metadata
fastboot "$@" -w
fastboot "$@" set_active a
fastboot "$@" reboot fastboot
`

function inspection(overrides: Partial<XiaomiPackageInspection> = {}): XiaomiPackageInspection {
  return {
    filename: 'sea.tgz',
    entries: [
      { path: 'rom/images/boot.img', size: 1024, type: 'file' },
      { path: 'rom/flash_all.bat', size: batchScript.length, type: 'file' },
      { path: 'rom/flash_all.sh', size: shellScript.length, type: 'file' }
    ],
    scripts: [
      { path: 'rom/flash_all.bat', basename: 'flash_all.bat', content: batchScript },
      { path: 'rom/flash_all.sh', basename: 'flash_all.sh', content: shellScript }
    ],
    totalUncompressedBytes: 2048,
    inspectedAt: '2026-07-10T00:00:00.000Z',
    ...overrides
  }
}

describe('path normalization', () => {
  it.each([
    ['%~dp0images\\boot.img', 'images/boot.img'],
    ['%~dp0\\images\\boot.img', 'images/boot.img'],
    ['.\\images\\boot.img', 'images/boot.img'],
    ['images/boot.img', 'images/boot.img']
  ])('normalizes %s', (input, expected) => {
    expect(normalizeXiaomiArchivePath(input)).toBe(expected)
  })

  it.each(['../boot.img', '/images/boot.img', 'C:\\images\\boot.img'])(
    'rejects unsafe path %s',
    (input) => {
      expect(normalizeXiaomiArchivePath(input)).toBeNull()
    }
  )
})

describe('Xiaomi BAT and shell parsers', () => {
  it('normalizes allowed BAT operations in source order', () => {
    const parsed = new XiaomiBatchParser().parse('rom/flash_all.bat', batchScript)

    expect(parsed.unsupportedLines).toEqual([])
    expect(parsed.expectedProducts).toEqual(['sea'])
    expect(parsed.referencedFiles).toEqual(['images/boot.img'])
    expect(parsed.operations.map((operation) => operation.type)).toEqual([
      'assert-product',
      'flash',
      'erase',
      'wipe',
      'set-active',
      'reboot'
    ])
  })

  it('normalizes the equivalent shell operations', () => {
    const parsed = new XiaomiShellParser().parse('rom/flash_all.sh', shellScript)
    expect(parsed.unsupportedLines).toEqual([])
    expect(parsed.operations).toEqual(
      new XiaomiBatchParser().parse('rom/flash_all.bat', batchScript).operations
    )
  })

  it('records ignored lines and blocks unknown or unlock commands', () => {
    const parsed = parseXiaomiScriptLines(
      'flash_all.bat',
      'echo start\nfastboot flashing unlock\ndel images\\boot.img',
      'batch'
    )

    expect(parsed.ignoredLines).toHaveLength(1)
    expect(parsed.unsupportedLines).toHaveLength(2)
  })

  it('does not hide a second Fastboot command inside a product assertion line', () => {
    const parsed = new XiaomiBatchParser().parse(
      'flash_all.bat',
      'fastboot getvar product product: sea & fastboot erase userdata\r\n'
    )

    expect(parsed.operations).toHaveLength(0)
    expect(parsed.unsupportedLines[0]?.reason).toContain('額外 Fastboot')
  })
})

describe('XiaomiFlashPlanService', () => {
  it('builds an executable plan and derives effects from operations', () => {
    const [plan] = new XiaomiFlashPlanService().createPlans(inspection())

    expect(plan).toMatchObject({
      mode: 'clean-all',
      expectedProducts: ['sea'],
      referencedFiles: ['images/boot.img'],
      missingFiles: [],
      executable: true,
      effects: {
        wipesUserdata: true,
        wipesMetadata: true,
        locksBootloader: false,
        changesSlot: true,
        requiresFastbootd: true,
        flashesCriticalPartitions: true
      }
    })
  })

  it('blocks execution for unknown commands and missing images', () => {
    const unsafeBatch = `${batchScript}unknown-tool --write\nfastboot flash vendor images/vendor.img\n`
    const data = inspection({
      scripts: [
        {
          path: 'rom/flash_all.bat',
          basename: 'flash_all.bat',
          content: unsafeBatch
        }
      ]
    })
    const [plan] = new XiaomiFlashPlanService().createPlans(data)

    expect(plan?.executable).toBe(false)
    expect(plan?.unsupportedLines).toHaveLength(1)
    expect(plan?.missingFiles).toEqual(['images/vendor.img'])
  })

  it('blocks BAT and SH operation mismatches', () => {
    const mismatchedShell = shellScript.replace('flash boot', 'flash vendor_boot')
    const data = inspection({
      scripts: [
        { path: 'rom/flash_all.bat', basename: 'flash_all.bat', content: batchScript },
        {
          path: 'rom/flash_all.sh',
          basename: 'flash_all.sh',
          content: mismatchedShell
        }
      ]
    })
    const [plan] = new XiaomiFlashPlanService().createPlans(data)

    expect(plan?.executable).toBe(false)
    expect(plan?.unsupportedLines.some((item) => item.reason.includes('不一致'))).toBe(true)
  })

  it('derives lock effects without hiding the lock operation', () => {
    const lockScript = `${batchScript}fastboot flashing lock\n`
    const data = inspection({
      scripts: [
        {
          path: 'rom/flash_all_lock.bat',
          basename: 'flash_all_lock.bat',
          content: lockScript
        }
      ]
    })
    const [plan] = new XiaomiFlashPlanService().createPlans(data)
    expect(plan?.mode).toBe('clean-all-and-lock')
    expect(plan?.effects.locksBootloader).toBe(true)
    expect(plan?.operations).toContainEqual({
      type: 'lock-bootloader',
      command: 'flashing lock'
    })
  })
})
