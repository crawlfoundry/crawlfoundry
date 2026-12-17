import type { Filter, Position } from '@crawlfoundry/contracts/keywords'
import type { Search } from './context.ts'
import { periodStart } from './period.ts'
import { rankingDefaults } from './keyword-library-data.ts'

// Library filters for tracked daily positions, used by the domain overview and the
// keyword detail. The rankings page reads its own model (rankings-data.ts).

export function rankingFilter(search: Pick<Search, 'zeit' | 'rnDepth'>, now = Date.now()): Filter {
  const since = periodStart(search.zeit ?? '30', now)
  return { ...rankingDefaults, daily: true, since: since || undefined, rankDepth: search.rnDepth }
}

export function inPeriod(history: Position[], span: Search['zeit'], now: number) {
  const start = periodStart(span, now)
  return history.filter((p) => p.observedAt >= start && p.observedAt <= now)
}
