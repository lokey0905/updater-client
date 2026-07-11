import { defineStore } from 'pinia'
import { ref } from 'vue'

import {
  createDefaultFastbootDiagnosticService,
  createFastbootDiagnosticExport,
  type FastbootDiagnosticService
} from '../services/FastbootDiagnosticService'
import {
  FastbootDiagnosticError,
  type FastbootBrowserCapabilities,
  type FastbootDiagnosticErrorCode,
  type FastbootDiagnosticExport,
  type FastbootDiagnosticReport,
  type FastbootVariableResult
} from '../types'

export type FastbootDiagnosticsStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'probing'
  | 'success'
  | 'error'
  | 'disconnected'

export function createFastbootDiagnosticsStore(
  service: FastbootDiagnosticService,
  storeId = 'fastboot-diagnostics'
) {
  return defineStore(storeId, () => {
    const status = ref<FastbootDiagnosticsStatus>('idle')
    const connected = ref(false)
    const browserChecked = ref(false)
    const browser = ref<FastbootBrowserCapabilities>(service.browserCapabilities())
    const report = ref<FastbootDiagnosticReport | null>(null)
    const variables = ref<FastbootVariableResult[]>([])
    const errorCode = ref<FastbootDiagnosticErrorCode | null>(null)
    const errorMessage = ref<string | null>(null)
    const startedAt = ref<string | null>(null)
    const completedAt = ref<string | null>(null)
    let operation = 0

    function checkBrowserSupport(): void {
      browser.value = service.browserCapabilities()
      browserChecked.value = true
    }

    function clearError(): void {
      errorCode.value = null
      errorMessage.value = null
    }

    function applyError(error: unknown): void {
      report.value = null
      status.value = 'error'
      if (error instanceof FastbootDiagnosticError) {
        errorCode.value = error.code
        errorMessage.value = error.message
        if (error.context) {
          variables.value = error.context.variables
          browser.value = error.context.browser
          startedAt.value = error.context.startedAt
          completedAt.value = error.context.completedAt
        }
        return
      }
      errorCode.value = 'unknown'
      errorMessage.value = 'Fastboot 診斷發生未知錯誤。'
    }

    async function connect(): Promise<void> {
      const currentOperation = ++operation
      clearError()
      checkBrowserSupport()
      status.value = 'connecting'

      try {
        await service.connect()
        if (currentOperation !== operation) return
        connected.value = service.isConnected()
        status.value = connected.value ? 'connected' : 'error'
      } catch (error: unknown) {
        if (currentOperation !== operation) return
        connected.value = false
        applyError(error)
      }
    }

    async function readDeviceInformation(): Promise<void> {
      const currentOperation = ++operation
      clearError()
      status.value = 'probing'

      try {
        const nextReport = await service.probeConnectedDevice()
        if (currentOperation !== operation) return
        report.value = nextReport
        variables.value = nextReport.variables
        browser.value = nextReport.browser
        startedAt.value = nextReport.startedAt
        completedAt.value = nextReport.completedAt
        connected.value = service.isConnected()
        status.value = 'success'
      } catch (error: unknown) {
        if (currentOperation !== operation) return
        connected.value = service.isConnected()
        applyError(error)
      }
    }

    async function connectAndProbe(): Promise<void> {
      await connect()
      if (connected.value) await readDeviceInformation()
    }

    async function disconnect(): Promise<void> {
      ++operation
      await service.disconnect()
      connected.value = false
      status.value = 'disconnected'
    }

    function exportDiagnosticData(applicationVersion?: string): FastbootDiagnosticExport {
      return createFastbootDiagnosticExport(
        {
          report: report.value,
          variables: variables.value,
          browser: browser.value,
          startedAt: startedAt.value,
          completedAt: completedAt.value,
          errorCode: errorCode.value
        },
        applicationVersion
      )
    }

    function exportDiagnosticJson(applicationVersion?: string): Blob {
      return new Blob([JSON.stringify(exportDiagnosticData(applicationVersion), null, 2)], {
        type: 'application/json'
      })
    }

    async function reset(): Promise<void> {
      await disconnect()
      report.value = null
      variables.value = []
      startedAt.value = null
      completedAt.value = null
      clearError()
      status.value = 'idle'
    }

    return {
      status,
      connected,
      browserChecked,
      browser,
      report,
      variables,
      errorCode,
      errorMessage,
      startedAt,
      completedAt,
      checkBrowserSupport,
      connect,
      readDeviceInformation,
      connectAndProbe,
      disconnect,
      exportDiagnosticData,
      exportDiagnosticJson,
      reset
    }
  })
}

const fastbootDiagnosticService = createDefaultFastbootDiagnosticService()

export const useFastbootDiagnosticsStore = createFastbootDiagnosticsStore(fastbootDiagnosticService)
