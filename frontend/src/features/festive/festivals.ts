export type FestivalId = 'newyear' | 'spring' | 'midautumn' | 'halloween' | 'christmas'
export type FestivalSetting = 'auto' | 'off' | FestivalId

export const festivals: { id: FestivalId; name: string }[] = [
  { id: 'newyear', name: '元旦' }, { id: 'spring', name: '春节' }, { id: 'midautumn', name: '中秋' },
  { id: 'halloween', name: '万圣节' }, { id: 'christmas', name: '圣诞' },
]

// 农历节日按公历日期表推算；超出表范围时不启用，不做近似。
const springDates: Record<number, [number, number]> = { 2025: [1, 29], 2026: [2, 17], 2027: [2, 6], 2028: [1, 26], 2029: [2, 13], 2030: [2, 3], 2031: [1, 23], 2032: [2, 11], 2033: [1, 31], 2034: [2, 19], 2035: [2, 8] }
const moonDates: Record<number, [number, number]> = { 2025: [10, 6], 2026: [9, 25], 2027: [9, 15], 2028: [10, 3], 2029: [9, 22], 2030: [9, 12], 2031: [10, 1], 2032: [9, 19], 2033: [9, 8], 2034: [9, 27], 2035: [9, 16] }

const day = (year: number, month: number, date: number) => new Date(year, month - 1, date).getTime()
const within = (now: Date, center: number, before: number, after: number) => {
  const today = day(now.getFullYear(), now.getMonth() + 1, now.getDate()), span = 86_400_000
  return today >= center - before * span && today <= center + after * span
}

export function activeFestival(now = new Date()): FestivalId | undefined {
  const year = now.getFullYear(), month = now.getMonth() + 1, date = now.getDate()
  if ((month === 12 && date >= 30) || (month === 1 && date <= 3)) return 'newyear'
  const spring = springDates[year]
  if (spring && within(now, day(year, ...spring), 3, 15)) return 'spring'
  const moon = moonDates[year]
  if (moon && within(now, day(year, ...moon), 3, 2)) return 'midautumn'
  if ((month === 10 && date >= 25) || (month === 11 && date === 1)) return 'halloween'
  if (month === 12 && date >= 18 && date <= 26) return 'christmas'
}

export const resolveFestival = (setting: FestivalSetting, now = new Date()) => setting === 'off' ? undefined : setting === 'auto' ? activeFestival(now) : setting
