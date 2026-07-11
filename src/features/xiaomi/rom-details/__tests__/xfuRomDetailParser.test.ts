import { describe, expect, it } from 'vitest'

import type { XiaomiFastbootRom } from '../../catalog/types'
import detailFixture from '../__fixtures__/sea-hyperos-detail.md?raw'
import { parseXfuRomDetailMarkdown, RomDetailParseError } from '../parsers/xfuRomDetailParser'

const rom: XiaomiFastbootRom = {
  id: 'hyperos:sea:os1',
  codename: 'sea',
  deviceName: 'Redmi Note 12S Taiwan',
  operatingSystem: 'HyperOS',
  branch: 'Stable',
  method: 'Fastboot',
  region: 'Taiwan',
  regionCode: 'TW',
  version: 'OS1.0.8.0.UHZTWXM',
  androidVersion: '14.0',
  sizeText: '5.7 GB',
  releaseDate: '2024-11-08',
  detailPath: '/hyperos/sea/stable/OS1.0.8.0.UHZTWXM/',
  sourceUrl: 'https://raw.example/archive.md'
}

describe('parseXfuRomDetailMarkdown', () => {
  it('selects the Fastboot card instead of the Recovery card', () => {
    const details = parseXfuRomDetailMarkdown(detailFixture, {
      rom,
      sourceUrl: 'https://raw.example/detail.md'
    })

    expect(details.filename).toMatch(/\.tgz$/)
    expect(details.filename).not.toBe('recovery.zip')
    expect(details.md5).toBe('0068aafcca87f806107670e3329237f7')
    expect(details.mirrors).toHaveLength(5)
    expect(details.mirrors.every((mirror) => mirror.url.startsWith('https://'))).toBe(true)
  })

  it('parses Fastboot metadata and changelog line breaks', () => {
    const details = parseXfuRomDetailMarkdown(detailFixture, {
      rom,
      sourceUrl: 'https://raw.example/detail.md'
    })

    expect(details).toMatchObject({
      codename: 'sea',
      deviceName: 'Redmi Note 12S Taiwan',
      operatingSystem: 'HyperOS',
      version: 'OS1.0.8.0.UHZTWXM',
      branch: 'Stable',
      sizeText: '5.7 GB',
      releaseDate: '2024-11-08',
      changelog: '[System]\nUpdated security patch.'
    })
  })

  it('throws when no matching Fastboot card exists', () => {
    const recoveryOnly = detailFixture.replace('<b>Type: </b>Fastboot', '<b>Type: </b>Recovery')
    expect(() =>
      parseXfuRomDetailMarkdown(recoveryOnly, {
        rom,
        sourceUrl: 'https://raw.example/detail.md'
      })
    ).toThrow(RomDetailParseError)
  })

  it('throws for an invalid MD5', () => {
    const invalid = detailFixture.replace('0068aafcca87f806107670e3329237f7', 'not-an-md5')
    expect(() =>
      parseXfuRomDetailMarkdown(invalid, {
        rom,
        sourceUrl: 'https://raw.example/detail.md'
      })
    ).toThrow(RomDetailParseError)
  })

  it('keeps a downloadable Fastboot TGZ when upstream MD5 is Unknown', () => {
    const unknownMd5 = detailFixture.replace('0068aafcca87f806107670e3329237f7', 'Unknown')
    const details = parseXfuRomDetailMarkdown(unknownMd5, {
      rom,
      sourceUrl: 'https://raw.example/detail.md'
    })

    expect(details.md5).toBeNull()
    expect(details.filename).toMatch(/\.tgz$/)
    expect(details.mirrors.some((mirror) => mirror.hostname === 'bn.d.miui.com')).toBe(true)
  })
})
