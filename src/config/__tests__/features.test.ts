import { describe, expect, it } from 'vitest'

import { parseBooleanFeatureFlag } from '../features'

describe('feature flags', () => {
  it('enables an experimental feature only for the exact string true', () => {
    expect(parseBooleanFeatureFlag('true')).toBe(true)
    expect(parseBooleanFeatureFlag('TRUE')).toBe(false)
    expect(parseBooleanFeatureFlag('1')).toBe(false)
    expect(parseBooleanFeatureFlag(true)).toBe(false)
    expect(parseBooleanFeatureFlag(undefined)).toBe(false)
  })

  it('keeps diagnostics and experimental flashing as independent flags', () => {
    const diagnostics = parseBooleanFeatureFlag('true')
    const flashing = parseBooleanFeatureFlag('false')

    expect(diagnostics).toBe(true)
    expect(flashing).toBe(false)
  })

  it('keeps the unverified ROM override disabled unless explicitly set to true', () => {
    expect(parseBooleanFeatureFlag(undefined)).toBe(false)
    expect(parseBooleanFeatureFlag('false')).toBe(false)
    expect(parseBooleanFeatureFlag('true')).toBe(true)
  })
})
