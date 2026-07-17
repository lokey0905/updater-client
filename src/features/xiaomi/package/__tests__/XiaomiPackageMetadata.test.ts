import { describe, expect, it } from 'vitest'

import { inspectXiaomiTarStream } from '../services/inspectXiaomiTgz'
import { chunkedStream, createTar } from './tarTestUtils'

describe('Xiaomi package metadata', () => {
  it('captures and strictly parses images/anti_version.txt', async () => {
    const tar = createTar([
      { name: 'opal/images/anti_version.txt', content: '1\n' },
      { name: 'opal/flash_all.bat', content: '@echo off' }
    ])

    const result = await inspectXiaomiTarStream('opal.tgz', chunkedStream(tar, 37))

    expect(result.antiRollback).toEqual({
      packageVersion: 1,
      path: 'opal/images/anti_version.txt',
      source: 'images/anti_version.txt'
    })
  })

  it.each([
    ['negative', '-1'],
    ['binary-control', `1${String.fromCharCode(0)}2`],
    ['non-integer', 'one']
  ])('rejects invalid anti metadata: %s', async (_name, content) => {
    const tar = createTar([{ name: 'opal/images/anti_version.txt', content }])
    await expect(inspectXiaomiTarStream('opal.tgz', chunkedStream(tar, 31))).rejects.toThrow(
      /anti_version/
    )
  })

  it('rejects anti metadata above the dedicated size limit', async () => {
    const tar = createTar([
      { name: 'opal/images/anti_version.txt', content: new Uint8Array(65).fill(49) }
    ])
    await expect(inspectXiaomiTarStream('opal.tgz', chunkedStream(tar, 29))).rejects.toThrow(
      /64 bytes/
    )
  })
})
