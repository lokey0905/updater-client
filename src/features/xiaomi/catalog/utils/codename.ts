export const CODENAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/

export class InvalidXiaomiCodenameError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidXiaomiCodenameError'
  }
}

export function normalizeXiaomiCodename(input: string): string {
  const normalized = input.trim().toLowerCase()

  if (!normalized) {
    throw new InvalidXiaomiCodenameError('請輸入裝置代號。')
  }

  if (!CODENAME_PATTERN.test(normalized)) {
    throw new InvalidXiaomiCodenameError(
      '裝置代號格式不正確，只能包含小寫英文字母、數字、底線及連字號。'
    )
  }

  return normalized
}
