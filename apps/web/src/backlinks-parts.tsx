import type { ReactNode } from 'react'
import type {
  BacklinkPackage,
  BacklinkPackagePrice,
  BacklinkPrices,
} from '@crawlfoundry/contracts/backlinks'
import { Button, EmptyState, GhostTable } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import { MarketLink } from './provider-link.tsx'
import { useLocked } from './empty-state-owner.tsx'
import { useFailureLabel } from './failure-reasons.ts'

// One of the three packages a page is made of: fetched, on its way, failed or not there yet.

export type Packs = {
  prices: BacklinkPrices | undefined
  // Opens the window with this package ticked. Undefined for people who may not buy.
  fetch: ((id: BacklinkPackage | 'all') => void) | undefined
}
export const packOf = ({ prices }: Packs, id: BacklinkPackage) =>
  prices?.packages?.find((pack) => pack.id === id)
export const packState = (pack: BacklinkPackagePrice | undefined) =>
  !pack
    ? undefined
    : pack.running
      ? 'running'
      : pack.state === 'withheld'
        ? 'withheld'
        : pack.parts.some(({ failure }) => failure)
          ? 'failed'
          : pack.date
            ? 'there'
            : 'missing'

// Why the last fetch brought nothing, and where the operator settles it.
export function FetchFailure({ issue }: { issue: BacklinkPackagePrice['parts'][number]['failure'] }) {
  const { t } = usePage()
  const failure = useFailureLabel()
  if (!issue?.reason) return t('lnSupplierSilent')
  return (
    <>
      {t(failure(issue.reason))} <MarketLink issue={issue} />
    </>
  )
}

const words = {
  overview: ['lnCourseMissing', 'lnCourseMissingText', 'lnCourseFailed', 'lnPackOverview'],
  links: ['lnLinksMissing', 'lnLinksMissingText', 'lnLinksFailed', 'lnPackLinks'],
  competition: ['lnRivalsMissing', 'lnRivalsMissingText', 'lnRivalsFailed', 'lnPackCompetition'],
} as const

// What to say where the values of a package are missing.
export function usePackWords(
  packs: Packs,
  id: BacklinkPackage,
  // Only where the button stands for the whole page.
  variant: 'primary' | 'plain' = 'plain',
  // Which list of the package is meant, when only some of them are kept back.
  kept = true,
) {
  const { t, go } = usePage()
  const pack = packOf(packs, id)
  const known = packState(pack)
  const state = known === 'withheld' && !kept ? 'missing' : known
  const [missing, text, failed] = words[id]
  const issue = pack?.parts.find((part) => part.failure)?.failure ?? null
  const none = pack?.unavailable === 'no_rivals'
  // An order would only find the saved list again.
  const shut = state === 'withheld' && !pack?.maximumCents
  const { fetch } = packs
  return {
    state,
    title:
      state === 'running'
        ? t('lnComing')
        : state === 'failed'
          ? t(failed)
          : state === 'withheld'
            ? t('lnWithheld')
            : t(none ? 'lnNoRivals' : missing),
    text:
      state === 'running' ? (
        t('lnComingText')
      ) : state === 'failed' ? (
        <FetchFailure issue={issue} />
      ) : state === 'withheld' ? (
        t(shut ? 'lnWithheldShut' : 'lnWithheldText')
      ) : (
        t(none ? 'lnNoRivalsText' : text)
      ),
    action: none ? (
      <Button variant={variant} onClick={() => go('/domains', {})}>
        {t('lnAddRivals')}
      </Button>
    ) : state !== 'running' && !shut && fetch && pack && !pack.unavailable ? (
      <Button
        variant={variant}
        icon={state === 'failed' ? 'refresh' : 'download'}
        onClick={() => fetch(id)}
      >
        {t(state === 'failed' ? 'lnFetchAgain' : id === 'links' ? 'lnFetchLinksShort' : 'lnFetch')}
      </Button>
    ) : undefined,
  }
}

// In place of a whole list.
export function PackEmpty({
  packs,
  id,
  kept,
  label,
  columns,
}: {
  packs: Packs
  id: BacklinkPackage
  kept?: boolean
  label: string
  columns: string[]
}) {
  const { state, title, text, action } = usePackWords(packs, id, 'primary', kept)
  const locked = !packs.fetch && !!packs.prices && state !== 'running' && !action
  const lock = useLocked(locked)
  return (
    <EmptyState
      state={
        state === 'running' ? 'running' : state === 'failed' ? 'failed' : locked ? 'locked' : 'start'
      }
      backdrop={<GhostTable label={label} columns={columns} rows={8} />}
      title={title}
      note={text}
      action={action}
      ask={lock.ask}
    />
  )
}

// Above a list that shows something although its package is missing, on its way or failed.
export function PackLine({
  packs,
  id,
  own,
}: {
  packs: Packs
  id: BacklinkPackage
  // How many rows come from the own sources alone.
  own: number | undefined
}) {
  const { t } = usePage()
  const { state, title, text, action } = usePackWords(packs, id, own === undefined ? 'plain' : 'primary')
  if (!state || (own === undefined && state !== 'running' && state !== 'failed')) return null
  const plain = own !== undefined && state !== 'running' && state !== 'failed'
  return (
    <section className={'panel ln-offer ' + state} role="status">
      <span className="ln-row-text">
        <b>{plain ? t('lnOwnRows', { count: own }) : title}</b>
        <span className="sub">{plain ? t('lnOwnRowsText') : text}</span>
      </span>
      {action}
    </section>
  )
}

// In place of the rows of one card.
export function Quiet({ title, text, action }: { title: string; text?: ReactNode; action?: ReactNode }) {
  return (
    <div className="ln-quiet" role="status">
      <b>{title}</b>
      {text && <span className="sub">{text}</span>}
      {action}
    </div>
  )
}
export function PackQuiet({ packs, id }: { packs: Packs; id: BacklinkPackage }) {
  const { title, text, action } = usePackWords(packs, id)
  return <Quiet title={title} text={text} action={action} />
}
