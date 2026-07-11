import type { XiaomiFastbootRom, XiaomiRomBranch } from '../../catalog/types'
import type { XiaomiFastbootRomDetails, XiaomiRomMirror } from '../types'
import {
  createSafeXiaomiRomMirror,
  isValidXiaomiFastbootFilename,
  XIAOMI_MD5_PATTERN
} from '../utils/romDownloadSafety'

export interface ParseXfuRomDetailOptions {
  rom: XiaomiFastbootRom
  sourceUrl: string
}

export class RomDetailParseError extends Error {
  constructor(message = 'ROM 詳細資料格式可能已變更，無法安全解析。') {
    super(message)
    this.name = 'RomDetailParseError'
  }
}

const FRONT_MATTER_PATTERN = /^\uFEFF?---\s*\r?\n[\s\S]*?\r?\n---\s*(?:\r?\n|$)/
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

function normalizeText(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim()
}

function getCardField(card: Element, fieldName: string): string | null {
  for (const item of card.querySelectorAll('li')) {
    const label = item.querySelector('b')
    const labelText = normalizeText(label?.textContent).replace(/:$/, '')
    if (labelText.toLowerCase() !== fieldName.toLowerCase()) continue

    const itemText = normalizeText(item.textContent)
    const rawLabel = normalizeText(label?.textContent)
    return normalizeText(itemText.slice(rawLabel.length)) || null
  }
  return null
}

function normalizeBranch(value: string | null): XiaomiRomBranch {
  switch (value?.toLowerCase()) {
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

function readTextWithBreaks(node: Node): string {
  let result = ''
  for (const child of node.childNodes) {
    if (child.nodeName.toLowerCase() === 'br') result += '\n'
    else if (child.nodeType === Node.TEXT_NODE) result += child.textContent ?? ''
    else result += readTextWithBreaks(child)
  }
  return result
    .split('\n')
    .map((line) => normalizeText(line))
    .filter(Boolean)
    .join('\n')
    .trim()
}

function getMirrorUrls(card: Element): string[] {
  const urls: string[] = []
  for (const button of card.querySelectorAll('button[onclick]')) {
    const onclick = button.getAttribute('onclick') ?? ''
    const match = /window\.open\(\s*['"]([^'"]+)['"]/.exec(onclick)
    if (match?.[1]) urls.push(match[1])
  }
  return urls
}

export function parseXfuRomDetailMarkdown(
  source: string,
  options: ParseXfuRomDetailOptions
): XiaomiFastbootRomDetails {
  const content = source.replace(FRONT_MATTER_PATTERN, '')
  if (!content.trim()) throw new RomDetailParseError()

  const document = new DOMParser().parseFromString(content, 'text/html')
  const fastbootCard = [...document.querySelectorAll('.card.card-body')].find(
    (card) =>
      getCardField(card, 'Type')?.toLowerCase() === 'fastboot' &&
      getCardField(card, 'Version') === options.rom.version
  )
  if (!fastbootCard) throw new RomDetailParseError('找不到對應版本的 Fastboot ROM 詳細資料。')

  const filename = normalizeText(fastbootCard.querySelector('[id="filename"]')?.textContent)
  const rawMd5 = normalizeText(fastbootCard.querySelector('[id="md5"]')?.textContent)
  if (!isValidXiaomiFastbootFilename(filename)) throw new RomDetailParseError()

  const md5 = XIAOMI_MD5_PATTERN.test(rawMd5)
    ? rawMd5.toLowerCase()
    : !rawMd5 || /^(?:unknown|n\/a)$/i.test(rawMd5)
      ? null
      : undefined
  if (md5 === undefined) throw new RomDetailParseError()

  const mirrorsById = new Map<string, XiaomiRomMirror>()
  for (const rawUrl of getMirrorUrls(fastbootCard)) {
    const mirror = createSafeXiaomiRomMirror(rawUrl, filename)
    if (mirror) mirrorsById.set(mirror.id, mirror)
  }
  const mirrors = [...mirrorsById.values()]
  if (mirrors.length === 0) {
    throw new RomDetailParseError('找不到安全且可辨識的 Fastboot ROM 下載來源。')
  }

  const codename = getCardField(fastbootCard, 'Codename')
  const deviceName = getCardField(fastbootCard, 'Device')
  if (codename !== options.rom.codename || !deviceName) throw new RomDetailParseError()

  const rawReleaseDate = getCardField(fastbootCard, 'Release Date')
  const changelogElement = fastbootCard.querySelector('[id="changelog_text"]')
  const changelog = changelogElement ? readTextWithBreaks(changelogElement) || null : null

  return {
    codename,
    deviceName,
    operatingSystem: options.rom.operatingSystem,
    version: options.rom.version,
    androidVersion: options.rom.androidVersion,
    branch: normalizeBranch(getCardField(fastbootCard, 'Branch')),
    filename,
    sizeText: getCardField(fastbootCard, 'Size'),
    releaseDate: rawReleaseDate && ISO_DATE_PATTERN.test(rawReleaseDate) ? rawReleaseDate : null,
    md5,
    mirrors,
    changelog
  }
}
