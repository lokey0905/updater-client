import { describe, expect, it } from 'vitest'

import emptyArchive from '../__fixtures__/empty.md?raw'
import hyperosArchive from '../__fixtures__/sea-hyperos.md?raw'
import malformedArchive from '../__fixtures__/malformed.md?raw'
import miuiArchive from '../__fixtures__/sea-miui.md?raw'
import { CatalogParseError, parseXfuArchiveMarkdown } from '../parsers/xfuArchiveParser'

const baseOptions = {
  codename: 'sea',
  operatingSystem: 'MIUI' as const,
  sourceUrl: 'https://raw.example/miui/sea.md'
}

describe('parseXfuArchiveMarkdown', () => {
  it('parses Fastboot rows and excludes Recovery rows', () => {
    const roms = parseXfuArchiveMarkdown(miuiArchive, baseOptions)

    expect(roms).toHaveLength(2)
    expect(roms.every((rom) => rom.method === 'Fastboot')).toBe(true)
    expect(roms.map((rom) => rom.version)).not.toContain('Recovery')
  })

  it('preserves the supplied MIUI and HyperOS operating-system labels', () => {
    const miui = parseXfuArchiveMarkdown(miuiArchive, baseOptions)
    const hyperos = parseXfuArchiveMarkdown(hyperosArchive, {
      ...baseOptions,
      operatingSystem: 'HyperOS'
    })

    expect(miui.every((rom) => rom.operatingSystem === 'MIUI')).toBe(true)
    expect(hyperos[0]?.operatingSystem).toBe('HyperOS')
  })

  it('decodes HTML entities and normalizes whitespace', () => {
    const [rom] = parseXfuArchiveMarkdown(miuiArchive, baseOptions)

    expect(rom?.deviceName).toBe('Redmi Note 12S & Taiwan')
  })

  it('ignores rows with fewer than eight cells', () => {
    const roms = parseXfuArchiveMarkdown(miuiArchive, baseOptions)

    expect(roms.some((rom) => rom.deviceName === 'Incomplete row')).toBe(false)
  })

  it('turns invalid dates and blank optional fields into null', () => {
    const rom = parseXfuArchiveMarkdown(miuiArchive, baseOptions).find(
      (item) => item.deviceName === 'Redmi Note 12S Global'
    )

    expect(rom?.releaseDate).toBeNull()
    expect(rom?.androidVersion).toBeNull()
    expect(rom?.sizeText).toBeNull()
    expect(rom?.branch).toBe('Unknown')
  })

  it('keeps trusted relative detail paths and rejects external URLs', () => {
    const roms = parseXfuArchiveMarkdown(miuiArchive, baseOptions)

    expect(roms[0]?.detailPath).toBe('/miui/sea/stable/V14.0.5.0.THZTWXM/')
    expect(roms[1]?.detailPath).toBeNull()
  })

  it('returns an empty list for an archive with only front matter', () => {
    expect(parseXfuArchiveMarkdown(emptyArchive, baseOptions)).toEqual([])
  })

  it('throws CatalogParseError when non-empty content has no recognizable rows', () => {
    expect(() => parseXfuArchiveMarkdown(malformedArchive, baseOptions)).toThrow(CatalogParseError)
  })
})
