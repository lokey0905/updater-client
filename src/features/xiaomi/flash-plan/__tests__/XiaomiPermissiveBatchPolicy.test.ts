import { describe, expect, it } from 'vitest'

import { XiaomiBatchParser } from '../parsers/XiaomiBatchParser'

function parse(content: string) {
  return new XiaomiBatchParser().parse('rom/flash_all.bat', content, {
    policyMode: 'miflash-compatibility'
  })
}

describe('permissive Xiaomi BAT policy', () => {
  it('classifies display-only BAT commands as host no-ops', () => {
    const result = parse(
      [
        'rem comment',
        ':: comment',
        '@echo off',
        'echo Flashing',
        'pause',
        'title MiFlash',
        'color 0A'
      ].join('\n')
    )

    expect(result.operations).toEqual([])
    expect(result.unsupportedLines).toEqual([])
    expect(
      result.lineClassifications?.every((entry) => entry.classification === 'host-no-op')
    ).toBe(true)
  })

  it('keeps an unrelated unknown host line as a non-blocking warning', () => {
    const result = parse('helper-tool --version')

    expect(result.operations).toEqual([])
    expect(result.unsupportedLines).toEqual([])
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        classification: 'unsupported-batch-command',
        blocking: false,
        severity: 'warning'
      })
    )
  })

  it.each([
    'powershell -File flash.ps1',
    'cmd /c flash.bat',
    'call other.bat',
    'certutil -decode boot.b64 images\\boot.img'
  ])('blocks host execution that can hide or modify the device workflow: %s', (line) => {
    const result = parse(line)

    expect(result.operations).toEqual([])
    expect(result.unsupportedLines).toHaveLength(1)
    expect(result.lineClassifications).toContainEqual(
      expect.objectContaining({ classification: 'unsupported-host-execution', blocking: true })
    )
  })

  it('blocks unresolved control flow only when it changes device operations', () => {
    const deviceBranch = parse('if exist flag.txt (\nfastboot erase userdata\n)')
    const displayBranch = parse('if exist flag.txt (\necho optional message\n)')

    expect(deviceBranch.operations).toEqual([])
    expect(deviceBranch.unsupportedLines).toHaveLength(1)
    expect(displayBranch.unsupportedLines).toEqual([])
  })

  it('blocks host control flow that can create or modify an image', () => {
    const result = parse('if exist source.img (\ncopy source.img images\\boot.img\n)')

    expect(result.unsupportedLines).toHaveLength(1)
    expect(result.lineClassifications).toContainEqual(
      expect.objectContaining({
        classification: 'unresolved-device-control-flow',
        blocking: true
      })
    )
  })

  it('blocks an early exit but ignores a terminal exit after device operations', () => {
    const early = parse('exit /B 0\nfastboot continue')
    const terminal = parse('fastboot continue\nexit /B 0')

    expect(early.unsupportedLines).toHaveLength(1)
    expect(terminal.unsupportedLines).toEqual([])
    expect(terminal.operations).toContainEqual(
      expect.objectContaining({ type: 'fastboot-command', command: 'continue' })
    )
  })

  it('turns every literal OEM command into an immutable typed operation', () => {
    const result = parse(
      [
        'fastboot oem device-info',
        'fastboot oem cdms',
        'fastboot oem unlock-go',
        'fastboot oem edl',
        'fastboot oem vendor-action 1'
      ].join('\n')
    )

    expect(result.unsupportedLines).toEqual([])
    expect(result.operations).toEqual([
      expect.objectContaining({ type: 'fastboot-command', risk: 'read-only' }),
      expect.objectContaining({ type: 'fastboot-command', risk: 'vendor-state-change' }),
      expect.objectContaining({ type: 'fastboot-command', risk: 'bootloader-unlock' }),
      expect.objectContaining({ type: 'fastboot-command', risk: 'mode-transition' }),
      expect.objectContaining({ type: 'fastboot-command', risk: 'opaque-vendor' })
    ])
    expect(
      result.operations.every(
        (operation) => operation.type !== 'fastboot-command' || Object.isFrozen(operation.args)
      )
    ).toBe(true)
  })

  it('blocks dynamic OEM and host-side Fastboot CLI operations', () => {
    const dynamic = parse('fastboot oem %command%')
    const update = parse('fastboot update rom.zip')

    expect(dynamic.operations).toEqual([])
    expect(dynamic.unsupportedLines).toHaveLength(1)
    expect(update.operations).toEqual([])
    expect(update.unsupportedLines).toHaveLength(1)
  })

  it('preserves literal flash, erase, format, wipe, slot, reboot, flashing and OEM order', () => {
    const result = parse(
      [
        'fastboot flash boot images\\boot.img',
        'fastboot erase misc',
        'fastboot format userdata',
        'fastboot -w',
        'fastboot set_active a',
        'fastboot reboot fastboot',
        'fastboot flashing unlock_critical',
        'fastboot oem cdms'
      ].join('\n')
    )

    expect(result.operations.map((operation) => operation.type)).toEqual([
      'flash',
      'erase',
      'format',
      'wipe',
      'set-active',
      'reboot',
      'fastboot-command',
      'fastboot-command'
    ])
    expect(result.operations.slice(-2)).toEqual([
      expect.objectContaining({ namespace: 'flashing', command: 'unlock_critical' }),
      expect.objectContaining({ namespace: 'oem', command: 'cdms' })
    ])
    expect(result.unsupportedLines).toEqual([])
  })
})
