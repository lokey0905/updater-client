const WINDOWS_ABSOLUTE_PATH = /\b[a-z]:\\(?:[^\s\\]+\\)*[^\s]*/gi
const USER_HOME_PATH = /\/(?:home|Users)\/[^\s/]+(?:\/[^\s]*)?/g

export function sanitizeFlashLogMessage(message: string | null): string | null {
  if (!message) return null
  return message
    .replace(/\bserial(?:no)?\s*[:=]\s*\S+/gi, 'serial=[redacted]')
    .replace(WINDOWS_ABSOLUTE_PATH, '[local-path-redacted]')
    .replace(USER_HOME_PATH, '[local-path-redacted]')
}
