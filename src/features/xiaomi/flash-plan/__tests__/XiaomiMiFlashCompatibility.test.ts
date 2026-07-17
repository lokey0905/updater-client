import { describe, expect, it } from 'vitest'

import type { XiaomiPackageInspection } from '../../package/types'
import opalBatchFixture from '../__fixtures__/opal-flash-all.bat?raw'
import { XiaomiBatchParser } from '../parsers/XiaomiBatchParser'
import {
  XiaomiFlashPlanResolver,
  XiaomiFlashPlanResolutionError
} from '../services/XiaomiFlashPlanResolver'
import { XiaomiFlashPlanService } from '../services/XiaomiFlashPlanService'
import { createScriptSemanticDiff, getXiaomiOperationKey } from '../services/scriptSemanticDiff'

const batch = `:: anti_version check
if exist %~dp0images\\anti_version.txt (for /f "delims==" %%a in (%~dp0images\\anti_version.txt) do (set CURRENT_ANTI_VER=%%a))
if [%CURRENT_ANTI_VER%] EQU [] set CURRENT_ANTI_VER=0
for /f "tokens=2 delims=: " %%i in ('fastboot %* getvar anti 2^>^&1 ^| findstr /r /c:"anti:"') do (set version=%%i)
if [%version%] EQU [] set version=0
set anticheck="antirollback check pass"
if %version% GTR %CURRENT_ANTI_VER% set anticheck="Current device antirollback version is greater than this pakcage"
echo %anticheck% | findstr /r /c:"pass" || @echo "Antirollback check error" && exit /B 1
fastboot %* getvar product 2>&1 | findstr "opal" || exit /B 1
fastboot %* getvar crc 2>&1 | findstr /r /c:"^crc: 1" && if %errorlevel% equ 0 (
fastboot %* flash crclist %~dp0images\\crclist.txt || exit /B 1
fastboot %* flash sparsecrclist %~dp0images\\sparsecrclist.txt || exit /B 1
)
fastboot %* flash dtbo_a %~dp0images\\dtbo.img || exit /B 1
fastboot %* flash md1img_b %~dp0images\\md1img.img || exit /B 1
fastboot %* flash userdata %~dp0images\\userdata.img || exit /B 1
fastboot %* oem cdms
fastboot %* reboot
`

const shell = `# anti_version check
if [ -e $(dirname $0)/images/anti_version.txt ]; then
CURRENT_ANTI_VER=\`cat $(dirname $0)/images/anti_version.txt\`
fi
if [ -z "$CURRENT_ANTI_VER" ]; then CURRENT_ANTI_VER=0; fi
ver=\`fastboot $* getvar anti 2>&1 | grep -oP "anti: \\K[0-9]+"\`
if [ -z "$ver" ]; then ver=0; fi
if [ $ver -gt $CURRENT_ANTI_VER ]; then echo "Current device antirollback version is greater than this pakcage"; exit 1; fi
fastboot $* getvar product 2>&1 | grep "opal"
fastboot $* getvar crc 2>&1 | grep "^crc: 1"
if [ $? -eq 0 ]; then
fastboot $* flash crclist images/crclist.txt || exit 1
fastboot $* flash sparsecrclist images/sparsecrclist.txt || exit 1
fi
fastboot $* flash userdata images/userdata.img || exit 1
fastboot $* flash dtbo_a images/dtbo.img || exit 1
fastboot $* oem cdms
fastboot $* reboot
`

function inspection(): XiaomiPackageInspection {
  const paths = [
    'images/crclist.txt',
    'images/sparsecrclist.txt',
    'images/dtbo.img',
    'images/md1img.img',
    'images/userdata.img'
  ]
  return {
    filename: 'opal.tgz',
    entries: [
      ...paths.map((path) => ({ path: `rom/${path}`, size: 1, type: 'file' as const })),
      { path: 'rom/images/anti_version.txt', size: 1, type: 'file' },
      { path: 'rom/flash_all.bat', size: batch.length, type: 'file' },
      { path: 'rom/flash_all.sh', size: shell.length, type: 'file' }
    ],
    scripts: [
      { path: 'rom/flash_all.bat', basename: 'flash_all.bat', content: batch },
      { path: 'rom/flash_all.sh', basename: 'flash_all.sh', content: shell }
    ],
    antiRollback: {
      packageVersion: 1,
      path: 'rom/images/anti_version.txt',
      source: 'images/anti_version.txt'
    },
    totalUncompressedBytes: 100,
    inspectedAt: new Date(0).toISOString()
  }
}

function semanticInspection(
  batchContent: string,
  shellContent: string,
  imagePaths: string[]
): XiaomiPackageInspection {
  return {
    filename: 'semantic.tgz',
    entries: [
      ...imagePaths.map((path) => ({ path: `rom/${path}`, size: 1, type: 'file' as const })),
      { path: 'rom/flash_all.bat', size: batchContent.length, type: 'file' },
      { path: 'rom/flash_all.sh', size: shellContent.length, type: 'file' }
    ],
    scripts: [
      { path: 'rom/flash_all.bat', basename: 'flash_all.bat', content: batchContent },
      { path: 'rom/flash_all.sh', basename: 'flash_all.sh', content: shellContent }
    ],
    antiRollback: null,
    totalUncompressedBytes: 100,
    inspectedAt: new Date(0).toISOString()
  }
}

describe('Xiaomi MiFlash compatibility dialect', () => {
  it('extracts the reduced OPAL BAT fixture without duplicating recognized guards', () => {
    const parsed = new XiaomiBatchParser().parse('opal/flash_all.bat', opalBatchFixture, {
      policyMode: 'miflash-compatibility',
      antiRollbackVersion: 1
    })
    const keys = parsed.operations.map(getXiaomiOperationKey)

    expect(parsed.unsupportedLines).toEqual([])
    expect(parsed.issues.filter((issue) => issue.blockType === 'anti-rollback')).toHaveLength(1)
    expect(
      parsed.issues.filter((issue) => issue.blockType === 'crc-conditional-flash')
    ).toHaveLength(1)
    expect(parsed.operations.filter((operation) => operation.type === 'conditional')).toHaveLength(
      1
    )
    expect(keys).toEqual([
      'assert-anti-rollback:1',
      'assert-product:opal',
      expect.stringContaining('conditional:crc=1'),
      'erase:misc',
      'flash:md1img_b:images/md1img.img',
      'set-active:a',
      'vendor-command:oem:cdms'
    ])
    expect(keys).not.toContain('flash:crclist:images/crclist.txt')
    expect(keys).not.toContain('flash:sparsecrclist:images/sparsecrclist.txt')
  })

  it('keeps canonical BAT order, structured control blocks, and BAT-only md1img_b', () => {
    const [plan] = new XiaomiFlashPlanService('miflash-compatibility').createPlans(inspection())
    const keys = plan?.operations.map(getXiaomiOperationKey) ?? []

    expect(plan?.canonicalScript).toBe('rom/flash_all.bat')
    expect(plan?.compatibilityCandidate).toBe(true)
    expect(keys).toEqual([
      'assert-anti-rollback:1',
      'assert-product:opal',
      expect.stringContaining('conditional:crc=1'),
      'flash:dtbo_a:images/dtbo.img',
      'flash:md1img_b:images/md1img.img',
      'flash:userdata:images/userdata.img',
      'vendor-command:oem:cdms',
      'reboot:system'
    ])
    expect(plan?.shellDiff.onlyInBatch.map((entry) => entry.key)).toContain(
      'flash:md1img_b:images/md1img.img'
    )
    expect(plan?.shellDiff.warnings).toContainEqual(
      expect.objectContaining({
        classification: 'only-in-batch',
        key: 'flash:md1img_b:images/md1img.img',
        severity: 'high',
        blocking: false
      })
    )
    expect(plan?.issues.filter((issue) => issue.blocking)).toEqual([])
    expect(
      plan?.issues.filter((issue) => issue.classification === 'script-semantic-difference')
    ).toSatisfy((issues: Array<{ blocking: boolean }>) =>
      issues.every((issue) => issue.blocking === false)
    )
    expect(plan?.issues.filter((issue) => issue.blockType === 'anti-rollback')).toHaveLength(1)
    expect(
      plan?.issues.filter((issue) => issue.blockType === 'crc-conditional-flash')
    ).toHaveLength(1)
    expect(plan?.effects.wipesUserdata).toBe(true)
    expect(plan?.vendorCommandWarnings).toEqual([
      expect.objectContaining({
        operationKey: 'vendor-command:oem:cdms',
        blocking: false,
        requiresConfirmation: true
      })
    ])
    expect(plan?.shellDiff.warnings.map((warning) => warning.key)).not.toContain(
      'vendor-command:oem:cdms'
    )
  })

  it('parses every literal OEM command and blocks only dynamic OEM input', () => {
    const exact = new XiaomiBatchParser().parse('flash_all.bat', 'fastboot %* oem cdms', {
      policyMode: 'miflash-compatibility'
    })
    expect(exact.operations).toContainEqual(
      expect.objectContaining({
        type: 'fastboot-command',
        namespace: 'oem',
        command: 'cdms',
        rawCommand: 'oem cdms',
        risk: 'vendor-state-change'
      })
    )
    expect(exact.unsupportedLines).toEqual([])

    const literalCommands: Array<[string, string]> = [
      ['fastboot oem device-info', 'read-only'],
      ['fastboot oem cdms2', 'opaque-vendor'],
      ['fastboot oem cdms anything', 'vendor-state-change'],
      ['fastboot oem lock', 'bootloader-lock'],
      ['fastboot oem unlock-go', 'bootloader-unlock'],
      ['fastboot oem edl', 'mode-transition']
    ]
    for (const [line, risk] of literalCommands) {
      const parsed = new XiaomiBatchParser().parse('flash_all.bat', line, {
        policyMode: 'miflash-compatibility'
      })
      expect(parsed.operations).toContainEqual(
        expect.objectContaining({ type: 'fastboot-command', namespace: 'oem', risk })
      )
      expect(parsed.unsupportedLines).toEqual([])
    }

    expect(
      new XiaomiBatchParser().parse('flash_all.bat', 'fastboot oem %command%', {
        policyMode: 'miflash-compatibility'
      }).unsupportedLines
    ).toHaveLength(1)
  })

  it('retains literal erase, format, slot, reboot, flashing and OEM order', () => {
    const parsed = new XiaomiBatchParser().parse(
      'flash_all.bat',
      [
        'fastboot erase misc',
        'fastboot format userdata',
        'fastboot set_active a',
        'fastboot reboot bootloader',
        'fastboot flashing unlock',
        'fastboot oem foo literal-arg'
      ].join('\n'),
      { policyMode: 'miflash-compatibility' }
    )

    expect(parsed.operations.map((operation) => operation.type)).toEqual([
      'erase',
      'format',
      'set-active',
      'reboot',
      'fastboot-command',
      'fastboot-command'
    ])
    expect(parsed.operations.at(-1)).toMatchObject({
      type: 'fastboot-command',
      namespace: 'oem',
      command: 'foo',
      args: ['literal-arg'],
      rawCommand: 'oem foo literal-arg'
    })
    expect(parsed.unsupportedLines).toEqual([])
  })

  it('reports SH-only and reordered operations without changing BAT order', () => {
    const batchOperations = [
      { type: 'flash' as const, partition: 'dtbo', archivePath: 'images/dtbo.img' },
      { type: 'flash' as const, partition: 'vbmeta', archivePath: 'images/vbmeta.img' }
    ]
    const shellOperations = [
      batchOperations[1],
      batchOperations[0],
      { type: 'erase' as const, partition: 'misc' }
    ].filter((operation) => operation !== undefined)
    const diff = createScriptSemanticDiff(batchOperations, shellOperations)

    expect(batchOperations.map(getXiaomiOperationKey)).toEqual([
      'flash:dtbo:images/dtbo.img',
      'flash:vbmeta:images/vbmeta.img'
    ])
    expect(diff.onlyInShell.map((entry) => entry.key)).toEqual(['erase:misc'])
    expect(diff.reordered.map((entry) => entry.key)).toEqual(
      expect.arrayContaining(['flash:dtbo:images/dtbo.img', 'flash:vbmeta:images/vbmeta.img'])
    )
    expect(diff.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          classification: 'reordered-independent-flash',
          blocking: false
        }),
        expect.objectContaining({
          classification: 'destructive-effect-difference',
          key: 'erase:misc',
          blocking: false
        })
      ])
    )
  })

  it('compares exact oem cdms semantically without policy fields or source ranges', () => {
    const batchOperation = {
      type: 'fastboot-command' as const,
      namespace: 'oem' as const,
      command: 'cdms',
      args: [],
      rawCommand: 'oem cdms',
      risk: 'vendor-state-change' as const,
      sourceScript: 'flash_all.bat',
      sourceLine: 62
    }
    const shellOperation = {
      ...batchOperation,
      sourceScript: 'flash_all.sh',
      sourceLine: 55
    }
    const diff = createScriptSemanticDiff([batchOperation], [shellOperation])

    expect(getXiaomiOperationKey(batchOperation)).toBe('vendor-command:oem:cdms')
    expect(diff.hasDifferences).toBe(false)
    expect(diff.warnings).toEqual([])
  })

  it('keeps OPAL reorder and BAT-only differences as six cross-platform warnings', () => {
    const batchFlashes = [
      ['boot_b', 'boot.img'],
      ['dtbo_a', 'dtbo.img'],
      ['dtbo_b', 'dtbo.img'],
      ['rescue', 'rescue.img'],
      ['vbmeta_a', 'vbmeta.img'],
      ['spmfw_a', 'spmfw.img'],
      ['spmfw_b', 'spmfw.img'],
      ['pi_img_a', 'pi_img.img'],
      ['pi_img_b', 'pi_img.img'],
      ['dpm_a', 'dpm.img'],
      ['md1img_a', 'md1img.img'],
      ['md1img_b', 'md1img.img'],
      ['userdata', 'userdata.img']
    ] as const
    const shellFlashes = [
      ['boot_b', 'boot.img'],
      ['rescue', 'rescue.img'],
      ['dtbo_a', 'dtbo.img'],
      ['dtbo_b', 'dtbo.img'],
      ['vbmeta_a', 'vbmeta.img'],
      ['spmfw_a', 'spmfw.img'],
      ['pi_img_a', 'pi_img.img'],
      ['spmfw_b', 'spmfw.img'],
      ['pi_img_b', 'pi_img.img'],
      ['dpm_a', 'dpm.img'],
      ['md1img_a', 'md1img.img'],
      ['userdata', 'userdata.img']
    ] as const
    const batchContent = [
      'fastboot %* getvar product 2>&1 | findstr "opal" || exit /B 1',
      ...batchFlashes.map(
        ([partition, image]) => `fastboot %* flash ${partition} %~dp0images\\${image} || exit /B 1`
      )
    ].join('\n')
    const shellContent = [
      'fastboot $* getvar product 2>&1 | grep "opal"',
      ...shellFlashes.map(
        ([partition, image]) => `fastboot $* flash ${partition} images/${image} || exit 1`
      )
    ].join('\n')
    const imagePaths = [...new Set(batchFlashes.map(([, image]) => `images/${image}`))]
    const data = semanticInspection(batchContent, shellContent, imagePaths)
    const plan = new XiaomiFlashPlanService('miflash-compatibility').createPlans(data)[0]
    if (!plan) throw new Error('OPAL compatibility plan missing')

    const detailedWarnings = plan.shellDiff.warnings
    const semanticIssues = plan.issues.filter(
      (issue) => issue.classification === 'script-semantic-difference'
    )
    expect(detailedWarnings).toHaveLength(5)
    expect(
      detailedWarnings
        .filter((warning) => warning.classification === 'reordered-independent-flash')
        .map((warning) => warning.key)
    ).toEqual([
      'flash:dtbo_b:images/dtbo.img',
      'flash:rescue:images/rescue.img',
      'flash:spmfw_b:images/spmfw.img',
      'flash:pi_img_a:images/pi_img.img'
    ])
    expect(detailedWarnings).toContainEqual(
      expect.objectContaining({
        classification: 'only-in-batch',
        key: 'flash:md1img_b:images/md1img.img',
        severity: 'high',
        blocking: false
      })
    )
    expect(semanticIssues).toHaveLength(6)
    expect(semanticIssues.every((issue) => !issue.blocking)).toBe(true)
    expect(plan.issues.filter((issue) => issue.blocking)).toEqual([])
    expect(
      plan.operations
        .filter((operation) => operation.type === 'flash')
        .map((operation) => operation.partition)
    ).toEqual(batchFlashes.map(([partition]) => partition))
  })

  it('keeps reorder-only differences advisory in both policy modes', () => {
    const batchContent = [
      'fastboot %* getvar product 2>&1 | findstr "opal" || exit /B 1',
      'fastboot %* flash dtbo_a %~dp0images\\dtbo.img || exit /B 1',
      'fastboot %* flash dtbo_b %~dp0images\\dtbo.img || exit /B 1'
    ].join('\n')
    const shellContent = [
      'fastboot $* getvar product 2>&1 | grep "opal"',
      'fastboot $* flash dtbo_b images/dtbo.img || exit 1',
      'fastboot $* flash dtbo_a images/dtbo.img || exit 1'
    ].join('\n')
    const data = semanticInspection(batchContent, shellContent, ['images/dtbo.img'])
    const compatibility = new XiaomiFlashPlanService('miflash-compatibility').createPlans(data)[0]
    const strict = new XiaomiFlashPlanService('strict').createPlans(data)[0]

    expect(compatibility?.executable).toBe(true)
    expect(compatibility?.issues.filter((issue) => issue.blocking)).toEqual([])
    expect(compatibility?.shellDiff.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          classification: 'reordered-independent-flash',
          severity: 'info',
          blocking: false
        })
      ])
    )
    expect(compatibility?.operations.map(getXiaomiOperationKey)).toEqual([
      'assert-product:opal',
      'flash:dtbo_a:images/dtbo.img',
      'flash:dtbo_b:images/dtbo.img'
    ])
    expect(strict?.executable).toBe(true)
    expect(
      strict?.issues
        .filter((issue) => issue.classification === 'script-semantic-difference')
        .every((issue) => !issue.blocking)
    ).toBe(true)
  })

  it('keeps a high-severity BAT-only flash advisory and preserves it after resolution', () => {
    const batchContent = [
      'fastboot %* getvar product 2>&1 | findstr "opal" || exit /B 1',
      'fastboot %* flash boot_a %~dp0images\\boot.img || exit /B 1',
      'fastboot %* flash md1img_b %~dp0images\\md1img.img || exit /B 1'
    ].join('\n')
    const shellContent = [
      'fastboot $* getvar product 2>&1 | grep "opal"',
      'fastboot $* flash boot_a images/boot.img || exit 1'
    ].join('\n')
    const data = semanticInspection(batchContent, shellContent, [
      'images/boot.img',
      'images/md1img.img'
    ])
    const plan = new XiaomiFlashPlanService('miflash-compatibility').createPlans(data)[0]
    if (!plan) throw new Error('compatibility plan missing')
    const warning = plan.shellDiff.warnings.find(
      (entry) => entry.key === 'flash:md1img_b:images/md1img.img'
    )

    expect(warning).toMatchObject({
      classification: 'only-in-batch',
      severity: 'high',
      blocking: false
    })
    expect(plan.executable).toBe(true)
    expect(plan.unsupportedLines).toEqual([])
    expect(plan.operations.map(getXiaomiOperationKey)).toEqual([
      'assert-product:opal',
      'flash:boot_a:images/boot.img',
      'flash:md1img_b:images/md1img.img'
    ])

    const resolved = new XiaomiFlashPlanResolver().resolve(plan, {
      product: 'opal',
      anti: null,
      crc: null
    })
    expect(resolved.operations.map(getXiaomiOperationKey)).toEqual([
      'flash:boot_a:images/boot.img',
      'flash:md1img_b:images/md1img.img'
    ])
  })

  it('allows exact oem cdms policy in strict mode while preserving separate confirmation', () => {
    const [plan] = new XiaomiFlashPlanService('strict').createPlans(inspection())
    expect(plan?.executable).toBe(true)
    expect(plan?.issues.filter((issue) => issue.blocking)).toEqual([])
    expect(plan?.vendorCommandWarnings).toContainEqual(
      expect.objectContaining({
        operationKey: 'vendor-command:oem:cdms',
        severity: 'high',
        blocking: false,
        requiresConfirmation: true
      })
    )
    expect(plan?.issues).not.toContainEqual(
      expect.objectContaining({
        classification: 'script-semantic-difference',
        blockType: 'oem-cdms'
      })
    )

    const exact = new XiaomiBatchParser().parse('flash_all.bat', 'fastboot %* oem cdms', {
      policyMode: 'strict'
    })
    expect(exact.unsupportedLines).toEqual([])
    expect(exact.issues).toContainEqual(
      expect.objectContaining({ blockType: 'oem-cdms', blocking: false, severity: 'high' })
    )

    const batchOnlyInspection = inspection()
    batchOnlyInspection.scripts = batchOnlyInspection.scripts.filter(
      (script) => script.basename === 'flash_all.bat'
    )
    const [batchOnlyPlan] = new XiaomiFlashPlanService('strict').createPlans(batchOnlyInspection)
    expect(batchOnlyPlan?.executable).toBe(true)
  })
})

describe('XiaomiFlashPlanResolver', () => {
  function compatibilityPlan() {
    const plan = new XiaomiFlashPlanService('miflash-compatibility').createPlans(inspection())[0]
    if (!plan) throw new Error('fixture plan missing')
    return plan
  }

  it('resolves anti and CRC before confirmation and freezes the final list', () => {
    const resolved = new XiaomiFlashPlanResolver().resolve(
      compatibilityPlan(),
      { product: 'opal', anti: '0', crc: '1' },
      new Date(0)
    )
    const keys = resolved.operations.map(getXiaomiOperationKey)

    expect(keys).toContain('flash:crclist:images/crclist.txt')
    expect(keys).toContain('flash:sparsecrclist:images/sparsecrclist.txt')
    expect(Object.isFrozen(resolved)).toBe(true)
    expect(Object.isFrozen(resolved.operations)).toBe(true)
  })

  it('treats missing anti as zero and missing CRC as condition false', () => {
    const resolved = new XiaomiFlashPlanResolver().resolve(compatibilityPlan(), {
      product: 'opal',
      anti: null,
      crc: null
    })
    const keys = resolved.operations.map(getXiaomiOperationKey)
    expect(keys).not.toContain('flash:crclist:images/crclist.txt')
  })

  it('hard-blocks anti rollback and non-empty invalid anti values', () => {
    const resolver = new XiaomiFlashPlanResolver()
    expect(() =>
      resolver.resolve(compatibilityPlan(), { product: 'opal', anti: '2', crc: '0' })
    ).toThrowError(XiaomiFlashPlanResolutionError)
    expect(() =>
      resolver.resolve(compatibilityPlan(), { product: 'opal', anti: 'invalid', crc: '0' })
    ).toThrowError(/無法解析/)
  })
})
