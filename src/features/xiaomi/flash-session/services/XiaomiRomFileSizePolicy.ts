const SIZE_PATTERN = /^(\d+(?:\.\d+)?)\s*(B|KB|MB|GB|TB)$/i
const UNIT_POWERS: Record<string, number> = {
  B: 0,
  KB: 1,
  MB: 2,
  GB: 3,
  TB: 4
}

export interface XiaomiRomFileSizeCheck {
  passed: boolean
  actualBytes: number
  displayedSize: string | null
}

export function checkXiaomiRomFileSize(
  actualBytes: number,
  displayedSize: string | null
): XiaomiRomFileSizeCheck {
  if (!Number.isSafeInteger(actualBytes) || actualBytes <= 0 || !displayedSize) {
    return { passed: false, actualBytes, displayedSize }
  }

  const match = SIZE_PATTERN.exec(displayedSize.trim())
  const value = Number(match?.[1])
  const power = match?.[2] ? UNIT_POWERS[match[2].toUpperCase()] : undefined
  if (!Number.isFinite(value) || value <= 0 || power === undefined) {
    return { passed: false, actualBytes, displayedSize }
  }

  // XFU sizes are rounded display values and upstream may use decimal or binary units.
  // Accept either convention with a bounded tolerance, never a missing or zero-sized file.
  const decimalExpected = value * 1000 ** power
  const binaryExpected = value * 1024 ** power
  const closeTo = (expected: number) => Math.abs(actualBytes - expected) / expected <= 0.1

  return {
    passed: closeTo(decimalExpected) || closeTo(binaryExpected),
    actualBytes,
    displayedSize
  }
}
