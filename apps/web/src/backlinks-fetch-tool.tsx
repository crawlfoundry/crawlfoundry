import type { BacklinkPackagePrice, BacklinkView } from '@crawlfoundry/contracts/backlinks'
import { HeadRoom, ToolButton } from '@crawlfoundry/ui'
import { packState, type Packs } from './backlinks-parts.tsx'
import type { SecondLinks } from './backlinks-second.tsx'
import { longDay, type BacklinkTarget } from './backlinks-state.ts'
import { usePage } from './context.ts'

const names = {
  overview: 'lnPackOverview',
  links: 'lnPackLinks',
  competition: 'lnPackCompetition',
} as const

// Fetching from the page head: a quiet icon that opens the window with the prices. Opening the
// page only reads what is saved, so the wheel turns for an order under way and for nothing else.
// How old the links are, what is missing and what did not arrive stands in its tip.
export function FetchTool({
  target,
  packs,
  modules,
  waiting,
  second,
  empty,
  lists,
}: {
  target: BacklinkTarget
  packs: Packs
  // The saved lists with their days.
  modules: BacklinkView['modules'] | undefined
  // An order is under way.
  waiting: boolean
  second: SecondLinks | undefined
  // An area without data carries the action in its middle.
  empty: boolean
  // The page shows the lists of one part of a domain, which have a fetch of their own.
  lists: boolean
}) {
  const { t, locale } = usePage()
  const { prices, fetch } = packs
  // The other supplier renews the links on display.
  const elsewhere = second?.renews === 'seranking'
  const newest = Object.values(modules ?? {})
    .toSorted()
    .at(-1)
  // Without use it keeps its place, so nothing beside it moves.
  const shown = !lists && (!empty || !!target.at) && !(elsewhere && !second.held)
  const list = (label: 'lnToolFailed' | 'lnToolMissing' | 'lnToolOld', found: BacklinkPackagePrice[]) =>
    found.length > 0 && t(label, { names: found.map(({ id }) => t(names[id])).join(', ') })
  const packages = (prices?.packages ?? []).filter(
    ({ running, unavailable }) => !running && !unavailable,
  )
  const failed = packages.filter((pack) => packState(pack) === 'failed')
  const rest = packages.filter((pack) => !failed.includes(pack))
  const hint = target.at
    ? t('b2StandShort', { date: longDay(target.at, locale) })
    : waiting
      ? t('lnComing')
      : [
          t('lnFetch'),
          newest && t('lnStandLinks', { date: longDay(newest, locale) }),
          list('lnToolFailed', failed),
          list(
            'lnToolMissing',
            rest.filter(({ state }) => state === 'never'),
          ),
          list(
            'lnToolOld',
            rest.filter(({ state }) => state === 'stale'),
          ),
          prices && !fetch && t('lnMayNotFetch'),
        ]
          .filter(Boolean)
          .join(' · ')
  return (
    <HeadRoom on={shown}>
      <ToolButton
        icon="refresh"
        aria-haspopup="dialog"
        label={waiting && !target.at ? t('lnComing') : t('lnFetch')}
        hint={hint}
        busy={waiting && !target.at}
        disabled={!fetch || elsewhere}
        onClick={() => fetch?.('all')}
      >
        {failed.length > 0 && !target.at && <i className="rk-runs-dot amber" aria-hidden="true" />}
      </ToolButton>
    </HeadRoom>
  )
}
