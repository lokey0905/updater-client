import { CatalogParseError } from '../errors'
import { createXiaomiRomId } from '../services/romCatalogService'
import type { XiaomiFastbootRom, XiaomiOperatingSystem, XiaomiRomBranch } from '../types'
import { detectXiaomiRomRegion } from '../utils/romRegion'

export interface ParseXfuArchiveOptions {
  codename: string
  operatingSystem: XiaomiOperatingSystem
  sourceUrl: string
}

const FRONT_MATTER_PATTERN = /^\uFEFF?---\s*\r?\n[\s\S]*?\r?\n---\s*(?:\r?\n|$)/
const ROW_PATTERN = /<tr\b[^>]*>[\s\S]*?<\/tr>/gi
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

function normalizeText(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim()
}

function normalizeOptionalText(value: string | null | undefined): string | null {
  const normalized = normalizeText(value)
  return normalized || null
}

function normalizeBranch(value: string): XiaomiRomBranch {
  switch (value.toLowerCase()) {
    case 'stable':
      return 'Stable'
    case 'stable beta':
      return 'Stable Beta'
    case 'weekly':
      return 'Weekly'
    case 'public beta':
      return 'Public Beta'
    default:
      return 'Unknown'
  }
}

function normalizeReleaseDate(value: string): string | null {
  const match = ISO_DATE_PATTERN.exec(value)
  if (!match) return null

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null
  }

  return value
}

function getDetailPath(cell: HTMLTableCellElement): string | null {
  const href = cell.querySelector('a')?.getAttribute('href')?.trim()
  return href && /^\/(?:miui|hyperos)\//.test(href) ? href : null
}

export function parseXfuArchiveMarkdown(
  source: string,
  options: ParseXfuArchiveOptions
): XiaomiFastbootRom[] {
  const content = source.replace(FRONT_MATTER_PATTERN, '')
  if (!content.trim()) return []

  const rowHtml = content.match(ROW_PATTERN)?.join('\n') ?? ''
  if (!rowHtml) throw new CatalogParseError()

  const html = `<table><tbody>${rowHtml}</tbody></table>`
  const document = new DOMParser().parseFromString(html, 'text/html')
  const roms: XiaomiFastbootRom[] = []
  let recognizableRows = 0

  for (const row of document.querySelectorAll('tr')) {
    const cells = row.querySelectorAll('td')
    if (cells.length < 8) continue
    recognizableRows += 1

    const method = normalizeText(cells[2]?.textContent)
    if (method.toLowerCase() !== 'fastboot') continue

    const deviceName = normalizeText(cells[0]?.textContent)
    const version = normalizeText(cells[3]?.textContent)
    if (!deviceName || !version) continue
    const region = detectXiaomiRomRegion(version, deviceName)

    const romWithoutId: Omit<XiaomiFastbootRom, 'id'> = {
      codename: options.codename,
      deviceName,
      operatingSystem: options.operatingSystem,
      branch: normalizeBranch(normalizeText(cells[1]?.textContent)),
      method: 'Fastboot',
      ...region,
      version,
      androidVersion: normalizeOptionalText(cells[4]?.textContent),
      sizeText: normalizeOptionalText(cells[5]?.textContent),
      releaseDate: normalizeReleaseDate(normalizeText(cells[6]?.textContent)),
      detailPath: getDetailPath(cells[7]),
      sourceUrl: options.sourceUrl
    }

    roms.push({
      id: createXiaomiRomId(romWithoutId),
      ...romWithoutId
    })
  }

  if (recognizableRows === 0) throw new CatalogParseError()
  return roms
}

export { CatalogParseError }
