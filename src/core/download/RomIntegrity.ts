export type RomIntegrityStatus =
  | 'trusted-match'
  | 'trusted-mismatch'
  | 'reference-unavailable'
  | 'not-calculated'

export interface RomIntegrityEvidence {
  status: RomIntegrityStatus
  calculatedMd5: string | null
  calculatedSha256: string | null
  checksumReferenceSource: string | null
  fileSizeBytes: number | null
  sizeCheckPassed: boolean
}

export function getRomIntegrityStatus(
  expectedMd5: string | null,
  calculatedMd5: string
): RomIntegrityStatus {
  if (!expectedMd5) return 'reference-unavailable'
  return expectedMd5.toLowerCase() === calculatedMd5.toLowerCase()
    ? 'trusted-match'
    : 'trusted-mismatch'
}

export function createNotCalculatedIntegrityEvidence(): RomIntegrityEvidence {
  return {
    status: 'not-calculated',
    calculatedMd5: null,
    calculatedSha256: null,
    checksumReferenceSource: null,
    fileSizeBytes: null,
    sizeCheckPassed: false
  }
}
