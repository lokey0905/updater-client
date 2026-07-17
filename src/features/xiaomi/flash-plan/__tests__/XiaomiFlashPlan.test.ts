import { describe, expect, it } from 'vitest'

import type { XiaomiPackageInspection } from '../../package/types'
import { XiaomiBatchParser } from '../parsers/XiaomiBatchParser'
import {
  normalizeXiaomiArchivePath,
  parseXiaomiScriptLines
} from '../parsers/normalizeFlashOperation'
import { XiaomiShellParser } from '../parsers/XiaomiShellParser'
import { XiaomiFlashPlanService } from '../services/XiaomiFlashPlanService'
import { getXiaomiOperationKey } from '../services/scriptSemanticDiff'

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
    antiRollback: null,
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
    expect(parsed.operations.map(getXiaomiOperationKey)).toEqual(
      new XiaomiBatchParser()
        .parse('rom/flash_all.bat', batchScript)
        .operations.map(getXiaomiOperationKey)
    )
  })

  it('records host no-ops, parses literal unlock, and blocks image deletion', () => {
    const parsed = parseXiaomiScriptLines(
      'flash_all.bat',
      'echo start\nfastboot flashing unlock\ndel images\\boot.img',
      'batch'
    )

    expect(parsed.ignoredLines).toHaveLength(1)
    expect(parsed.operations).toContainEqual(
      expect.objectContaining({
        type: 'fastboot-command',
        namespace: 'flashing',
        command: 'unlock',
        risk: 'bootloader-unlock'
      })
    )
    expect(parsed.unsupportedLines).toHaveLength(1)
  })

  it('does not hide a second Fastboot command inside a product assertion line', () => {
    const parsed = new XiaomiBatchParser().parse(
      'flash_all.bat',
      'fastboot getvar product product: sea & fastboot erase userdata\r\n'
    )

    expect(parsed.operations).toHaveLength(0)
    expect(parsed.unsupportedLines[0]?.reason).toContain('額外 Fastboot')
  })

  it('normalizes official OPAL shell guards and paths without hiding state-changing commands', () => {
    const opalShellFragment = `SCRIPT_PATH=$(dirname $0)
handle_error(){
    echo $@
    exit 2;
}
fastboot $* getvar product 2>&1 | grep "opal"
if [ $? -ne 0 ] ; then echo "Missmatching image and device"; exit 1; fi
fastboot $* flash preloader_a \${SCRIPT_PATH}/images/preloader_opal.bin || handle_error flash preloader_a error
fastboot $* flash boot_a \`dirname $0\`/images/boot.img
if [ $? -ne 0 ] ; then echo "Flash boot_a error"; exit 1; fi
fastboot $* flash userdata \`dirname $0\`/images/userdata.img
if [ $? -ne 0 ] ; then echo "Flash userdata error"; exit 1; fi
fastboot $* oem cdms
`
    const parsed = new XiaomiShellParser().parse('rom/flash_all.sh', opalShellFragment)

    expect(parsed.expectedProducts).toEqual(['opal'])
    expect(parsed.operations.map(getXiaomiOperationKey)).toEqual([
      'assert-product:opal',
      'flash:preloader_a:images/preloader_opal.bin',
      'flash:boot_a:images/boot.img',
      'flash:userdata:images/userdata.img',
      'vendor-command:oem:cdms'
    ])
    expect(parsed.unsupportedLines).toEqual([])
    expect(parsed.issues).toContainEqual(
      expect.objectContaining({
        blockType: 'oem-cdms',
        severity: 'high',
        blocking: false
      })
    )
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
    expect(plan?.unsupportedLines).toEqual([])
    expect(plan?.issues).toContainEqual(
      expect.objectContaining({ classification: 'unsupported-batch-command', blocking: false })
    )
    expect(plan?.missingFiles).toEqual(['images/vendor.img'])
  })

  it('keeps BAT canonical and reports SH operation mismatches without reordering BAT', () => {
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
    const [plan] = new XiaomiFlashPlanService('miflash-compatibility').createPlans(data)

    expect(plan?.executable).toBe(true)
    expect(plan?.canonicalScript).toBe('rom/flash_all.bat')
    expect(plan?.shellDiff.severity).toBe('high')
    expect(plan?.shellDiff.onlyInBatch.map((entry) => entry.key)).toContain(
      'flash:boot:images/boot.img'
    )
    expect(plan?.shellDiff.onlyInShell.map((entry) => entry.key)).toContain(
      'flash:vendor_boot:images/boot.img'
    )
  })

  it('never uses an SH-only package as an executable canonical plan', () => {
    const data = inspection({
      scripts: [{ path: 'rom/flash_all.sh', basename: 'flash_all.sh', content: shellScript }]
    })
    const [plan] = new XiaomiFlashPlanService('miflash-compatibility').createPlans(data)

    expect(plan?.canonicalScript).toBeNull()
    expect(plan?.executable).toBe(false)
    expect(plan?.unsupportedLines).toContainEqual(
      expect.objectContaining({ reason: expect.stringContaining('canonical flash_all*.bat') })
    )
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
    expect(plan?.operations).toContainEqual(
      expect.objectContaining({ type: 'lock-bootloader', command: 'flashing lock' })
    )
  })

  it('treats flashing userdata.img as destructive to user data', () => {
    const data = inspection({
      entries: [
        { path: 'rom/images/userdata.img', size: 1024, type: 'file' },
        { path: 'rom/flash_all.bat', size: 128, type: 'file' }
      ],
      scripts: [
        {
          path: 'rom/flash_all.bat',
          basename: 'flash_all.bat',
          content:
            'fastboot getvar product 2>&1 | findstr "opal"\nfastboot flash userdata images\\userdata.img\n'
        }
      ]
    })

    expect(new XiaomiFlashPlanService().createPlans(data)[0]?.effects.wipesUserdata).toBe(true)
  })
})
