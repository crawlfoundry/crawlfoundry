import { State } from '@crawlfoundry/ui'
import { positionTone } from '@crawlfoundry/contracts/domain-view'
import type { ResultRow } from '@crawlfoundry/contracts/result-pages'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { Num } from './domain-view-parts.tsx'
import { LoadProblem } from './evidence.tsx'

// Why a view of the result pages stays empty: its module is off, or loading failed.
export function Refused({ query }: { query: { error: unknown; refetch: () => Promise<unknown> } }) {
  const { t } = usePage()
  return query.error instanceof RequestError && query.error.code === 'forbidden' ? (
    <State icon="shield" title={t('kdModuleOff')} description={t('kdModuleOffHint')} />
  ) : (
    <LoadProblem query={query} />
  )
}

// The own place, its colour is the rating. Not found is a finding too, not a gap.
export function OwnPosition({
  position,
  depth,
  unknown,
  expired,
}: Pick<ResultRow, 'position' | 'depth' | 'unknown' | 'expired'>) {
  const { t } = usePage()
  if (position !== null) return <Num text={String(position)} tone={positionTone(position)} />
  if (expired) return <Num text="–" title={t('srpExpired')} />
  if (unknown?.length) return <Num text="–" title={t('srpUnreadable', { n: unknown[0]! })} />
  return depth > 0 ? (
    <Num text={t('srpOver', { depth })} tone="bad" title={t('srpNotFound', { depth })} />
  ) : (
    <Num text="–" />
  )
}
