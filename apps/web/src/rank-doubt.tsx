import type { RankDoubt, Searched } from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'

type Shown = { doubt?: RankDoubt | undefined; position: number | null; measuredAt: number | null }

// The full sentence behind an old position whose newest measurement is held back.
export function useDoubtText() {
  const { t, locale } = usePage()
  const date = new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit' })
  return ({ doubt, position, measuredAt }: Shown) =>
    doubt && position !== null && measuredAt !== null
      ? t(
          doubt.state === 'open'
            ? 'rkLossOpenText'
            : doubt.state === 'checking'
              ? 'rkLossCheckingText'
              : doubt.searched
                ? 'rkLossSearchedText'
                : 'rkLossShallowText',
          {
            position,
            depth: doubt.depth,
            before: date.format(measuredAt),
            date: date.format(doubt.observedAt),
          },
        )
      : undefined
}

// What the search engine looked for instead of the keyword. Plain text only.
export function SearchedNote({ searched }: { searched: Searched | undefined }) {
  const { t } = usePage()
  if (!searched) return null
  const { kind, phrase } = searched
  return (
    <p className="sub">
      {phrase === undefined || kind === 'adjusted'
        ? t('rkSearchedAdjusted')
        : t(
            kind === 'none'
              ? 'rkSearchedNone'
              : kind === 'included'
                ? 'rkSearchedIncluded'
                : 'rkSearchedReplaced',
            { phrase },
          )}
    </p>
  )
}

// The short line below the position. A list that was only too short needs none.
export function DoubtNote({ doubt }: { doubt: RankDoubt | undefined }) {
  const { t } = usePage()
  if (!doubt || doubt.state === 'shallow') return null
  const open = doubt.state === 'open'
  return (
    <small className="sub rk-doubt">
      <span className="desktop">{t(open ? 'rkLossOpen' : 'rkLossChecking')}</span>
      <span className="rk-doubt-short">{t(open ? 'rkLossOpenShort' : 'rkLossCheckingShort')}</span>
    </small>
  )
}
