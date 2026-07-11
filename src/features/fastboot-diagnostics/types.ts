export const FASTBOOT_REQUIRED_VARIABLES = ['product'] as const

export const FASTBOOT_OPTIONAL_VARIABLES = [
  'model',
  'unlocked',
  'secure',
  'current-slot',
  'slot-count',
  'is-userspace',
  'anti',
  'max-download-size',
  'variant',
  'hw-revision'
] as const

export const FASTBOOT_DIAGNOSTIC_VARIABLES = [
  ...FASTBOOT_REQUIRED_VARIABLES,
  ...FASTBOOT_OPTIONAL_VARIABLES
] as const

export type FastbootDiagnosticVariableName = (typeof FASTBOOT_DIAGNOSTIC_VARIABLES)[number]

export interface ReadonlyFastbootProbe {
  connect(): Promise<void>
  disconnect(): Promise<void>
  isConnected(): boolean
  getVariable(name: string): Promise<string | null>
}

export type FastbootVariableStatus = 'success' | 'unsupported' | 'failed'

export interface FastbootVariableResult {
  name: string
  status: FastbootVariableStatus
  rawValue: string | null
  normalizedValue: string | number | boolean | null
  durationMs: number
  errorCode?: string
}

export interface FastbootBrowserCapabilities {
  webUsbSupported: boolean
  secureContext: boolean
}

export interface FastbootDiagnosticReport {
  product: string
  mode: 'bootloader-fastboot' | 'fastbootd' | 'unknown'
  bootloaderState: 'unlocked' | 'locked' | 'unknown'
  variables: FastbootVariableResult[]
  browser: FastbootBrowserCapabilities
  startedAt: string
  completedAt: string
}

export type FastbootDiagnosticErrorCode =
  | 'browser-unsupported'
  | 'insecure-context'
  | 'permission-cancelled'
  | 'device-not-selected'
  | 'connection-failed'
  | 'device-disconnected'
  | 'required-variable-missing'
  | 'protocol-error'
  | 'unknown'

export interface FastbootDiagnosticAttemptContext {
  variables: FastbootVariableResult[]
  browser: FastbootBrowserCapabilities
  startedAt: string
  completedAt: string
}

export class FastbootDiagnosticError extends Error {
  readonly code: FastbootDiagnosticErrorCode
  readonly context: FastbootDiagnosticAttemptContext | null
  readonly cause: unknown

  constructor(
    code: FastbootDiagnosticErrorCode,
    message: string,
    options: { context?: FastbootDiagnosticAttemptContext; cause?: unknown } = {}
  ) {
    super(message)
    this.name = 'FastbootDiagnosticError'
    this.code = code
    this.context = options.context ?? null
    this.cause = options.cause
  }
}

export interface FastbootDiagnosticExportSnapshot {
  report: FastbootDiagnosticReport | null
  variables: FastbootVariableResult[]
  browser: FastbootBrowserCapabilities
  startedAt: string | null
  completedAt: string | null
  errorCode: FastbootDiagnosticErrorCode | null
}

export interface FastbootDiagnosticExport {
  schemaVersion: 1
  applicationVersion: string
  generatedAt: string
  diagnostic: {
    product: string | null
    model: string | null
    mode: FastbootDiagnosticReport['mode'] | null
    bootloaderState: FastbootDiagnosticReport['bootloaderState'] | null
    variables: FastbootVariableResult[]
    browser: FastbootBrowserCapabilities
    startedAt: string | null
    completedAt: string | null
    errorCode: FastbootDiagnosticErrorCode | null
  }
}
