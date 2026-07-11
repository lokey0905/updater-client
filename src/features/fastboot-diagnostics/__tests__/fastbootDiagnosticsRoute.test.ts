import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import { createFastbootDiagnosticsRoutes } from '@/router'

describe('Fastboot diagnostics feature boundary', () => {
  it('does not register or mount the diagnostics page when the flag is disabled', () => {
    expect(createFastbootDiagnosticsRoutes(false)).toEqual([])
  })

  it('registers only the read-only diagnostics route when diagnostics is enabled', () => {
    const routes = createFastbootDiagnosticsRoutes(true)

    expect(routes).toHaveLength(1)
    expect(routes[0]).toMatchObject({
      path: '/diagnostics/fastboot',
      name: 'fastboot_diagnostics'
    })
  })

  it('contains only read-only controls when flashing remains disabled', () => {
    const panelPath = resolve(
      process.cwd(),
      'src/features/fastboot-diagnostics/components/FastbootDiagnosticPanel.vue'
    )
    const source = readFileSync(panelPath, 'utf8')

    expect(source).toContain('連接 Fastboot 裝置')
    expect(source).toContain('讀取裝置資訊')
    expect(source).toContain('匯出診斷 JSON')
    for (const forbiddenLabel of [
      'Flash ROM',
      '>Erase<',
      '>Format<',
      '>Wipe<',
      'Set Active',
      '>Reboot<',
      '>Lock<'
    ]) {
      expect(source).not.toContain(forbiddenLabel)
    }
  })
})
