export const displayDate = (value?: string | number | null) =>
  value == null ? '—' : new Intl.DateTimeFormat('zh-CN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    hour12: false,
  }).format(new Date(value))

export function duration(seconds: number) {
  const total = Math.max(0, Math.floor(seconds))
  const fields = [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60]
  return fields.map((value) => String(value).padStart(2, '0')).join(':')
}

export function displayNumber(value?: number | null, digits = 0) {
  return value == null || !Number.isFinite(value) ? '—' : new Intl.NumberFormat('zh-CN', {
    maximumFractionDigits: digits,
  }).format(value)
}

export function messageFrom(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}
