export function formatTrafficReset(resetAt: string, now = Date.now()) {
  const minutes = Math.max(1, Math.ceil((Date.parse(resetAt) - now) / 60_000))
  const days = Math.floor(minutes / 1440), hours = Math.floor(minutes / 60) % 24, rest = minutes % 60
  if (days) return `${days}天${hours ? `${hours}h` : ''}`
  if (hours) return `${hours}h${rest ? `${rest}min` : ''}`
  return `${minutes}min`
}
