import { googleUpdates } from '@crawlfoundry/contracts/rankings'
import type { Translate } from './messages.ts'

// Sparse histories mark the first measurement during a rollout, never a later day.
export function googleEvents(t: Translate, days: string[], updates = googleUpdates) {
  const byDay = new Map<string, string>()
  for (const { name, from, to, approximateEnd } of updates) {
    const day = days.find((d) => d >= from && (!to || d <= to))
    if (!day) continue
    const end = !to ? t('rkUpdateOngoing') : approximateEnd ? t('rkUpdateEstimate', { day: to }) : to
    const note = name + ' · ' + from + ' – ' + end
    const other = byDay.get(day)
    byDay.set(day, other ? other + ' · ' + note : note)
  }
  return { label: t('rkGoogleUpdates'), byDay }
}
