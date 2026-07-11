import { WebUsbFastbootTransport } from '@/core/transports/fastboot/WebUsbFastbootTransport'
import { FastbootTransportError } from '@/core/transports/fastboot/FastbootTransportError'

import {
  FASTBOOT_DIAGNOSTIC_VARIABLES,
  FastbootDiagnosticError,
  type FastbootBrowserCapabilities,
  type FastbootDiagnosticAttemptContext,
  type FastbootDiagnosticErrorCode,
  type FastbootDiagnosticExport,
  type FastbootDiagnosticExportSnapshot,
  type FastbootDiagnosticReport,
  type FastbootVariableResult,
  type ReadonlyFastbootProbe
} from '../types'

const BOOLEAN_VARIABLES = new Set(['unlocked', 'secure', 'is-userspace'])
const NUMERIC_VARIABLES = new Set(['slot-count', 'anti', 'max-download-size'])

interface FastbootDiagnosticServiceOptions {
  getBrowserCapabilities?: () => FastbootBrowserCapabilities
  now?: () => number
}

function createWebUsbReadonlyFastbootProbe(): ReadonlyFastbootProbe {
  const transport = new WebUsbFastbootTransport()

  return Object.freeze({
    connect: () => transport.connect(),
    disconnect: () => transport.disconnect(),
    isConnected: () => transport.isConnected(),
    getVariable: (name: string) => transport.getVariable(name)
  })
}

export function getFastbootBrowserCapabilities(): FastbootBrowserCapabilities {
  return {
    webUsbSupported: typeof navigator !== 'undefined' && 'usb' in navigator,
    secureContext: typeof window !== 'undefined' && window.isSecureContext === true
  }
}

export function normalizeFastbootBoolean(rawValue: string | null): boolean | null {
  const normalized = rawValue?.trim().toLowerCase()
  if (normalized === 'yes' || normalized === 'true' || normalized === '1') return true
  if (normalized === 'no' || normalized === 'false' || normalized === '0') return false
  return null
}

function normalizeFastbootNumber(rawValue: string): number | null {
  const normalized = rawValue.trim()
  if (!/^(?:0x[a-f0-9]+|\d+)$/i.test(normalized)) return null
  const value = Number.parseInt(normalized, normalized.toLowerCase().startsWith('0x') ? 16 : 10)
  return Number.isSafeInteger(value) ? value : null
}

export function normalizeFastbootValue(
  name: string,
  rawValue: string | null
): string | number | boolean | null {
  if (rawValue === null) return null
  if (BOOLEAN_VARIABLES.has(name)) return normalizeFastbootBoolean(rawValue)
  if (NUMERIC_VARIABLES.has(name)) return normalizeFastbootNumber(rawValue)
  const normalized = rawValue.trim()
  return normalized || null
}

function errorMessage(code: FastbootDiagnosticErrorCode): string {
  switch (code) {
    case 'browser-unsupported':
      return '此瀏覽器不支援 WebUSB。'
    case 'insecure-context':
      return 'Fastboot 診斷只能在 HTTPS 或本機安全環境中使用。'
    case 'permission-cancelled':
      return '已取消選擇裝置。'
    case 'device-not-selected':
      return '尚未選擇 Fastboot 裝置。'
    case 'connection-failed':
      return '裝置連線失敗。'
    case 'device-disconnected':
      return 'Fastboot 裝置已中斷連線。'
    case 'required-variable-missing':
      return '無法讀取必要的 product 變數。'
    case 'protocol-error':
      return 'Fastboot 通訊發生錯誤。'
    default:
      return 'Fastboot 診斷發生未知錯誤。'
  }
}

function getErrorName(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('name' in error)) return null
  return typeof error.name === 'string' ? error.name : null
}

function classifyConnectionError(error: unknown): FastbootDiagnosticErrorCode {
  if (getErrorName(error) === 'NotFoundError') return 'permission-cancelled'
  if (error instanceof FastbootTransportError) {
    switch (error.code) {
      case 'cancelled':
        return 'permission-cancelled'
      case 'unsupported':
        return 'browser-unsupported'
      case 'not-connected':
        return 'device-not-selected'
      case 'disconnected':
        return 'device-disconnected'
      case 'permission':
      case 'device':
        return 'connection-failed'
      default:
        return 'unknown'
    }
  }
  return 'connection-failed'
}

function variableErrorCode(error: unknown): string {
  if (error instanceof FastbootTransportError) return error.code
  const name = getErrorName(error)
  if (name && name !== 'Error') return name
  return 'protocol-error'
}

function isUnsupportedVariable(error: unknown): boolean {
  return error instanceof FastbootTransportError && error.code === 'unsupported'
}

function isDisconnectError(error: unknown): boolean {
  return (
    (error instanceof FastbootTransportError &&
      (error.code === 'disconnected' || error.code === 'not-connected')) ||
    (error instanceof Error && /disconnect|device unavailable/i.test(error.message))
  )
}

function findNormalizedBoolean(variables: FastbootVariableResult[], name: string): boolean | null {
  const value = variables.find((variable) => variable.name === name)?.normalizedValue
  return typeof value === 'boolean' ? value : null
}

function findNormalizedString(variables: FastbootVariableResult[], name: string): string | null {
  const value = variables.find((variable) => variable.name === name)?.normalizedValue
  return typeof value === 'string' ? value : null
}

export class FastbootDiagnosticService {
  private probe: ReadonlyFastbootProbe | null = null
  private generation = 0
  private readonly createProbe: () => ReadonlyFastbootProbe
  private readonly getBrowserCapabilities: () => FastbootBrowserCapabilities
  private readonly now: () => number

  constructor(
    createProbe: () => ReadonlyFastbootProbe,
    options: FastbootDiagnosticServiceOptions = {}
  ) {
    this.createProbe = createProbe
    this.getBrowserCapabilities = options.getBrowserCapabilities ?? getFastbootBrowserCapabilities
    this.now = options.now ?? Date.now
  }

  browserCapabilities(): FastbootBrowserCapabilities {
    return this.getBrowserCapabilities()
  }

  isConnected(): boolean {
    return this.probe?.isConnected() ?? false
  }

  async connect(): Promise<void> {
    const browser = this.getBrowserCapabilities()
    if (!browser.webUsbSupported) {
      throw new FastbootDiagnosticError('browser-unsupported', errorMessage('browser-unsupported'))
    }
    if (!browser.secureContext) {
      throw new FastbootDiagnosticError('insecure-context', errorMessage('insecure-context'))
    }
    if (this.probe?.isConnected()) return

    const probe = this.createProbe()
    const run = ++this.generation
    this.probe = probe

    try {
      await probe.connect()
      if (run !== this.generation || this.probe !== probe) {
        throw new FastbootDiagnosticError(
          'device-disconnected',
          errorMessage('device-disconnected')
        )
      }
      if (!probe.isConnected()) {
        throw new FastbootDiagnosticError(
          'device-not-selected',
          errorMessage('device-not-selected')
        )
      }
    } catch (error: unknown) {
      const code = classifyConnectionError(error)
      const diagnosticError =
        error instanceof FastbootDiagnosticError
          ? error
          : new FastbootDiagnosticError(code, errorMessage(code), { cause: error })
      if (this.probe === probe) this.probe = null
      await probe.disconnect().catch(() => undefined)
      throw diagnosticError
    }
  }

  async probeConnectedDevice(): Promise<FastbootDiagnosticReport> {
    const probe = this.probe
    if (!probe?.isConnected()) {
      throw new FastbootDiagnosticError('device-not-selected', errorMessage('device-not-selected'))
    }

    const run = ++this.generation
    const browser = this.getBrowserCapabilities()
    const startedAtMs = this.now()
    const startedAt = new Date(startedAtMs).toISOString()
    const variables: FastbootVariableResult[] = []

    try {
      for (const name of FASTBOOT_DIAGNOSTIC_VARIABLES) {
        variables.push(await this.readVariable(probe, run, name))
      }
    } catch (error: unknown) {
      const completedAt = new Date(this.now()).toISOString()
      const context: FastbootDiagnosticAttemptContext = {
        variables,
        browser,
        startedAt,
        completedAt
      }
      if (error instanceof FastbootDiagnosticError) {
        throw new FastbootDiagnosticError(error.code, error.message, {
          context,
          cause: error.cause
        })
      }
      throw new FastbootDiagnosticError('protocol-error', errorMessage('protocol-error'), {
        context,
        cause: error
      })
    }

    const completedAt = new Date(this.now()).toISOString()
    const productResult = variables.find((variable) => variable.name === 'product')
    const product =
      productResult?.status === 'success' && typeof productResult.normalizedValue === 'string'
        ? productResult.normalizedValue
        : null

    if (!product) {
      throw new FastbootDiagnosticError(
        'required-variable-missing',
        errorMessage('required-variable-missing'),
        {
          context: { variables, browser, startedAt, completedAt }
        }
      )
    }

    const userspace = findNormalizedBoolean(variables, 'is-userspace')
    const unlocked = findNormalizedBoolean(variables, 'unlocked')

    return {
      product,
      mode:
        userspace === true ? 'fastbootd' : userspace === false ? 'bootloader-fastboot' : 'unknown',
      bootloaderState: unlocked === true ? 'unlocked' : unlocked === false ? 'locked' : 'unknown',
      variables,
      browser,
      startedAt,
      completedAt
    }
  }

  async connectAndProbe(): Promise<FastbootDiagnosticReport> {
    await this.connect()
    return this.probeConnectedDevice()
  }

  async disconnect(): Promise<void> {
    ++this.generation
    const probe = this.probe
    this.probe = null
    if (probe) await probe.disconnect().catch(() => undefined)
  }

  private ensureActive(run: number, probe: ReadonlyFastbootProbe): void {
    if (run !== this.generation || this.probe !== probe || !probe.isConnected()) {
      throw new FastbootDiagnosticError('device-disconnected', errorMessage('device-disconnected'))
    }
  }

  private async readVariable(
    probe: ReadonlyFastbootProbe,
    run: number,
    name: string
  ): Promise<FastbootVariableResult> {
    const startedAt = this.now()
    try {
      const rawValue = await probe.getVariable(name)
      this.ensureActive(run, probe)
      const normalizedValue = normalizeFastbootValue(name, rawValue)
      return {
        name,
        status: rawValue === null || rawValue.trim() === '' ? 'unsupported' : 'success',
        rawValue,
        normalizedValue,
        durationMs: Math.max(0, this.now() - startedAt)
      }
    } catch (error: unknown) {
      if (run !== this.generation || !probe.isConnected() || isDisconnectError(error)) {
        throw new FastbootDiagnosticError(
          'device-disconnected',
          errorMessage('device-disconnected'),
          { cause: error }
        )
      }
      return {
        name,
        status: isUnsupportedVariable(error) ? 'unsupported' : 'failed',
        rawValue: null,
        normalizedValue: null,
        durationMs: Math.max(0, this.now() - startedAt),
        errorCode: variableErrorCode(error)
      }
    }
  }
}

export function createDefaultFastbootDiagnosticService(): FastbootDiagnosticService {
  return new FastbootDiagnosticService(createWebUsbReadonlyFastbootProbe)
}

export function createFastbootDiagnosticExport(
  snapshot: FastbootDiagnosticExportSnapshot,
  applicationVersion = import.meta.env.VITE_APP_VERSION || '0.0.0'
): FastbootDiagnosticExport {
  const allowedVariables = new Set<string>(FASTBOOT_DIAGNOSTIC_VARIABLES)
  const variables = snapshot.variables
    .filter((variable) => allowedVariables.has(variable.name))
    .map((variable) => ({
      name: variable.name,
      status: variable.status,
      rawValue: variable.rawValue,
      normalizedValue: variable.normalizedValue,
      durationMs: variable.durationMs,
      ...(variable.errorCode ? { errorCode: variable.errorCode } : {})
    }))

  return {
    schemaVersion: 1,
    applicationVersion,
    generatedAt: new Date().toISOString(),
    diagnostic: {
      product: snapshot.report?.product ?? findNormalizedString(variables, 'product'),
      model: findNormalizedString(variables, 'model'),
      mode: snapshot.report?.mode ?? null,
      bootloaderState: snapshot.report?.bootloaderState ?? null,
      variables,
      browser: {
        webUsbSupported: snapshot.browser.webUsbSupported,
        secureContext: snapshot.browser.secureContext
      },
      startedAt: snapshot.report?.startedAt ?? snapshot.startedAt,
      completedAt: snapshot.report?.completedAt ?? snapshot.completedAt,
      errorCode: snapshot.errorCode
    }
  }
}
