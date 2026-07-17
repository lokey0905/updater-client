import { describe, expect, it } from 'vitest'

import type { XiaomiPackageInspection } from '../../package/types'
import cepheusBatch from '../__fixtures__/cepheus-flash-all.bat?raw'
import { XiaomiBatchParser } from '../parsers/XiaomiBatchParser'
import { XiaomiFlashPlanService } from '../services/XiaomiFlashPlanService'

function guardLine(productPatterns: string[], failure: string): string {
  const patterns = productPatterns.map((pattern) => `/c:"${pattern}"`).join(' ')
  return `fastboot %* getvar product 2>&1 | findstr /r ${patterns} || ${failure}`
}

function parse(content: string) {
  return new XiaomiBatchParser().parse('flash_all.bat', content, {
    policyMode: 'miflash-compatibility'
  })
}

function cepheusInspection(): XiaomiPackageInspection {
  return {
    filename: 'cepheus_images.tgz',
    entries: [
      { path: 'rom/flash_all.bat', size: cepheusBatch.length, type: 'file' },
      { path: 'rom/images/boot.img', size: 1, type: 'file' }
    ],
    scripts: [{ path: 'rom/flash_all.bat', basename: 'flash_all.bat', content: cepheusBatch }],
    antiRollback: null,
    totalUncompressedBytes: cepheusBatch.length + 1,
    inspectedAt: new Date(0).toISOString()
  }
}

describe('global Xiaomi product guard recognizer', () => {
  it.each(['cepheus', 'opal', 'light', 'foo_bar'])('recognizes literal codename %s', (codename) => {
    const result = parse(guardLine([`^product: *${codename}$`], 'exit /B 1'))
    expect(result.expectedProducts).toEqual([codename])
    expect(result.unsupportedLines).toEqual([])
  })

  it('consumes Xiaomi 9 dual-line guard as one exact assertion', () => {
    const result = parse(cepheusBatch)
    expect(result.expectedProducts).toEqual(['cepheus'])
    expect(result.operations[0]).toMatchObject({
      type: 'assert-product',
      allowedProducts: ['cepheus'],
      source: { sourceLineStart: 1, sourceLineEnd: 2 }
    })
    expect(result.issues.filter((issue) => issue.blockType === 'product-assertion')).toHaveLength(1)
    expect(result.unsupportedLines).toEqual([])
  })

  it('creates a ready compatibility plan for the Xiaomi 9 fixture', () => {
    const plan = new XiaomiFlashPlanService('miflash-compatibility').createPlans(
      cepheusInspection()
    )[0]
    expect(plan?.expectedProducts).toEqual(['cepheus'])
    expect(plan?.issues.filter((issue) => issue.blocking)).toEqual([])
    expect(plan?.executable).toBe(true)
  })

  it('hard-blocks an exact catalog/archive codename contradiction', () => {
    const plan = new XiaomiFlashPlanService('miflash-compatibility').createPlans(
      cepheusInspection(),
      { catalogCodename: 'cepheus_fake' }
    )[0]
    expect(plan?.expectedProducts).toEqual(['cepheus'])
    expect(plan?.executable).toBe(false)
    expect(plan?.issues).toContainEqual(
      expect.objectContaining({ blocking: true, reason: expect.stringContaining('不一致') })
    )
  })

  it('recognizes a single terminating guard', () => {
    const result = parse(guardLine(['^product: *opal'], 'exit /B 1'))
    expect(result.operations).toContainEqual(
      expect.objectContaining({ type: 'assert-product', allowedProducts: ['opal'] })
    )
  })

  it('does not treat echo-only filtering as an assertion', () => {
    const result = parse(guardLine(['^product: *opal'], 'echo mismatch'))
    expect(result.operations).toEqual([])
    expect(result.expectedProducts).toEqual([])
    expect(result.unsupportedLines).toHaveLength(1)
  })

  it('extracts, lowercases, and deduplicates multiple /c product patterns', () => {
    const result = parse(
      guardLine(['^product: *OPAL$', '^product: *opal', '^product: *opal_pro'], 'exit /B 1')
    )
    expect(result.expectedProducts).toEqual(['opal', 'opal_pro'])
  })

  it('hard-blocks dual-line guards with different product sets', () => {
    const result = parse(
      [
        guardLine(['^product: *opal'], 'echo mismatch'),
        guardLine(['^product: *cepheus'], 'exit /B 1')
      ].join('\n')
    )
    expect(result.expectedProducts).toEqual([])
    expect(result.unsupportedLines).toHaveLength(1)
    expect(result.issues).toContainEqual(
      expect.objectContaining({ blockType: 'product-assertion', blocking: true })
    )
  })

  it('rejects dynamic and unknown findstr patterns', () => {
    const dynamic = parse(guardLine(['^product: *%PRODUCT%'], 'exit /B 1'))
    const regex = parse(guardLine(['^product: *(opal|cepheus)'], 'exit /B 1'))
    expect(dynamic.operations).toEqual([])
    expect(regex.operations).toEqual([])
    expect(dynamic.unsupportedLines).toHaveLength(1)
    expect(regex.unsupportedLines).toHaveLength(1)
  })

  it('requires exact product membership instead of prefix matching', () => {
    const result = parse(guardLine(['^product: *cepheus'], 'exit /B 1'))
    const assertion = result.operations.find((operation) => operation.type === 'assert-product')
    expect(
      assertion?.type === 'assert-product' && assertion.allowedProducts.includes('cepheus')
    ).toBe(true)
    expect(
      assertion?.type === 'assert-product' && assertion.allowedProducts.includes('cepheus_fake')
    ).toBe(false)
  })
})
