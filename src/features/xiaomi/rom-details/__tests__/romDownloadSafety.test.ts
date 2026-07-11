import { describe, expect, it } from 'vitest'

import {
  createSafeXiaomiRomMirror,
  isXiaomiDownloadMirror,
  isValidXiaomiFastbootFilename,
  XIAOMI_MD5_PATTERN
} from '../utils/romDownloadSafety'

const filename = 'sea_images_OS1.0.8.0.tgz'

describe('ROM download safety', () => {
  it('accepts an HTTPS allowlisted mirror with matching basename', () => {
    expect(
      createSafeXiaomiRomMirror(`https://bigota.d.miui.com/OS1.0.8.0/${filename}`, filename)
    ).toMatchObject({ hostname: 'bigota.d.miui.com' })
  })

  it.each([
    `https://evil.example/${filename}`,
    `http://bigota.d.miui.com/${filename}`,
    `https://user:password@bigota.d.miui.com/${filename}`,
    'https://bigota.d.miui.com/different.tgz'
  ])('rejects unsafe URL %s', (url) => {
    expect(createSafeXiaomiRomMirror(url, filename)).toBeNull()
  })

  it('requires a TGZ filename and a complete MD5', () => {
    expect(isValidXiaomiFastbootFilename('recovery.zip')).toBe(false)
    expect(isValidXiaomiFastbootFilename(filename)).toBe(true)
    expect(XIAOMI_MD5_PATTERN.test('0068aafcca87f806107670e3329237f7')).toBe(true)
    expect(XIAOMI_MD5_PATTERN.test('0068aafcca')).toBe(false)
  })

  it('marks only bn.d.miui.com as the selectable download mirror', () => {
    const preferred = createSafeXiaomiRomMirror(
      `https://bn.d.miui.com/OS1.0.8.0/${filename}`,
      filename
    )
    const throttled = createSafeXiaomiRomMirror(
      `https://bigota.d.miui.com/OS1.0.8.0/${filename}`,
      filename
    )

    expect(preferred && isXiaomiDownloadMirror(preferred)).toBe(true)
    expect(throttled && isXiaomiDownloadMirror(throttled)).toBe(false)
  })
})
