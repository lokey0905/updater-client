import type { XiaomiRomMirror } from '../types'

export const XIAOMI_ROM_MIRROR_HOSTNAMES = new Set([
  'cdnorg.d.miui.com',
  'bkt-sgp-miui-ota-update-alisgp.oss-ap-southeast-1.aliyuncs.com',
  'bn.d.miui.com',
  'bigota.d.miui.com',
  'hugeota.d.miui.com'
])

export const XIAOMI_STREAMING_DOWNLOAD_HOSTNAMES = [
  'cdnorg.d.miui.com',
  'bkt-sgp-miui-ota-update-alisgp.oss-ap-southeast-1.aliyuncs.com',
  'bigota.d.miui.com',
  'hugeota.d.miui.com'
] as const
export const XIAOMI_PREFERRED_STREAMING_DOWNLOAD_HOSTNAME = XIAOMI_STREAMING_DOWNLOAD_HOSTNAMES[0]
export const XIAOMI_BROWSER_DOWNLOAD_HOSTNAME = 'bn.d.miui.com'

export const XIAOMI_MD5_PATTERN = /^[a-f0-9]{32}$/i

export function isValidXiaomiFastbootFilename(filename: string): boolean {
  return filename.endsWith('.tgz') && !filename.includes('/') && !filename.includes('\\')
}

export function createSafeXiaomiRomMirror(
  rawUrl: string,
  filename: string
): XiaomiRomMirror | null {
  if (!isValidXiaomiFastbootFilename(filename)) return null

  try {
    const url = new URL(rawUrl)
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      !XIAOMI_ROM_MIRROR_HOSTNAMES.has(url.hostname.toLowerCase())
    ) {
      return null
    }

    const basename = decodeURIComponent(url.pathname.split('/').pop() ?? '')
    if (basename !== filename) return null

    const hostname = url.hostname.toLowerCase()
    return {
      id: `${hostname}:${encodeURIComponent(filename)}`,
      hostname,
      url: url.toString()
    }
  } catch {
    return null
  }
}

export function isXiaomiStreamingDownloadMirror(mirror: XiaomiRomMirror): boolean {
  return (XIAOMI_STREAMING_DOWNLOAD_HOSTNAMES as readonly string[]).includes(
    mirror.hostname.toLowerCase()
  )
}

export function isXiaomiBrowserDownloadMirror(mirror: XiaomiRomMirror): boolean {
  return mirror.hostname.toLowerCase() === XIAOMI_BROWSER_DOWNLOAD_HOSTNAME
}

export function hasSafeXiaomiRomSource(mirrors: XiaomiRomMirror[], filename: string): boolean {
  return mirrors.some((mirror) => createSafeXiaomiRomMirror(mirror.url, filename) !== null)
}
