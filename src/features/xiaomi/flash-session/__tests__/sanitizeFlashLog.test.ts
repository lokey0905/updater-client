import { describe, expect, it } from 'vitest'

import { sanitizeFlashLogMessage } from '../services/sanitizeFlashLog'

describe('sanitizeFlashLogMessage', () => {
  it('removes serial values and local Windows or Unix home paths', () => {
    const sanitized = sanitizeFlashLogMessage(
      'serial=ABC123 file=C:\\Users\\lokey\\Downloads\\rom.img backup=/home/lokey/roms/boot.img'
    )

    expect(sanitized).not.toContain('ABC123')
    expect(sanitized).not.toContain('C:\\Users\\lokey')
    expect(sanitized).not.toContain('/home/lokey')
    expect(sanitized).toContain('[local-path-redacted]')
  })
})
