import { useState, type ReactNode } from 'react'
import type { BacklinkModule, BacklinkView } from '@crawlfoundry/contracts/backlinks'
import { Button, Dialog, PageHeader, Pager, ToolButton } from '@crawlfoundry/ui'
import type { Market } from '@crawlfoundry/contracts/keywords'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { AutomationHeadControl, useSchedulePlace } from './automation-tool.tsx'
import { usePage, type Search } from './context.ts'
import { DomainChooser } from './domain-chooser.tsx'
import { reportNames } from './market-report-data.ts'
import { pagerText } from './overview-pager.ts'
import { TargetChip } from './target-field.tsx'
import { targetSearch } from './target-search.ts'
import { backlinkSearch, longDay, number, type BacklinkTarget } from './backlinks-state.ts'

// Links count for a domain, the same in every market. The request names one nevertheless.
const linkMarket: Market = {
  market: 'DE',
  language: 'de',
  device: 'desktop',
  engine: 'google',
  location: null,
}

export type AreaTab = 'overview' | 'links' | 'chances'
export const areaTab = (search: Search): AreaTab =>
  search.blView === 'chances'
    ? 'chances'
    : search.blView === 'links' || search.blTable
      ? 'links'
      : 'overview'

// Title, tabs and buttons, the same on every tab. A button without use keeps its place.
export function AreaHead({
  target,
  shown,
  exporting,
  importing,
  looking,
  fetching,
  children,
}: {
  target: BacklinkTarget
  // Null on the page of the schedule, which is no tab.
  shown: AreaTab | null
  exporting?: (() => void) | undefined
  importing?: (() => void) | undefined
  looking: () => void
  // Fetches or renews the saved lists. The page of the schedule has none.
  fetching?: ReactNode
  // The main button.
  children?: ReactNode
}) {
  const { t, locale, site, search, go, href } = usePage()
  const views = { overview: undefined, links: 'links', chances: 'chances' } as const
  const address = (id: AreaTab) => backlinkSearch(search, { blView: views[id] })
  const place = useSchedulePlace(
    t('blTitle'),
    target.own ? (
      t('blTitle')
    ) : (
      <>
        {t('blTitle')} <bdi title={target.domain}>{target.domain}</bdi>
      </>
    ),
  )
  return (
    <PageHeader<AreaTab>
      {...place}
      tabs={{
        label: t('blTitle'),
        items: [
          { id: 'overview', label: t('lnTabOverview') },
          { id: 'links', label: t('lnTabLinks') },
          { id: 'chances', label: t('lnTabChances') },
        ],
        // The schedule is no tab, so none of them is the open one there.
        selected: shown ?? ('' as AreaTab),
        change: (id) => go('/backlinks', address(id)),
        href: (id) => href('/backlinks', address(id)),
      }}
      context={
        <>
          <TargetChip
            domain={target.domain}
            target={target.part}
            clear={() =>
              go('/backlinks', { ...address(shown ?? 'overview'), ...targetSearch(undefined) })
            }
          />
          {target.at && (
            <Button
              icon="close"
              className="bl2-at"
              title={t('b2BackToLatest')}
              onClick={() => go('/backlinks', { ...address(shown ?? 'overview'), blAt: undefined })}
            >
              {t('b2StandShort', { date: longDay(target.at, locale) })}
            </Button>
          )}
        </>
      }
      actions={
        <>
          {/* Without a list to save it stays in its place, so nothing beside it moves. */}
          <ToolButton icon="download" label={t('klExport')} disabled={!exporting} onClick={exporting} />
          {site.canStart && <AutomationHeadControl tool="links" activeView={shown === null} />}
          {importing && <ToolButton icon="document" label={t('lnImport')} onClick={importing} />}
          {!target.own && (
            <ToolButton
              icon="home"
              label={t('lnBackHome', { domain: site.domain })}
              onClick={() =>
                go(
                  '/backlinks',
                  backlinkSearch(search, {
                    ...address('overview'),
                    blDomain: undefined,
                    blAt: undefined,
                  }),
                )
              }
            />
          )}
          <ToolButton icon="globe" label={t('lnOther')} onClick={looking} />
          {fetching}
        </>
      }
      main={children}
    />
  )
}

// ---------------------------------------------------------------- another domain

export function OtherDomain({ target, close }: { target: BacklinkTarget; close: () => void }) {
  const { site, search, go } = usePage()
  return (
    <DomainChooser
      kind="links"
      current={{ domain: target.domain, part: target.part, market: linkMarket }}
      close={close}
      open={({ domain, part }) => {
        go(
          '/backlinks',
          backlinkSearch(search, {
            blAt: undefined,
            blDomain: domain === marketDomain(site.domain) ? undefined : domain,
            ...targetSearch(part),
            // The overview counts the whole domain, a part shows in its lists.
            blView: part ? 'links' : undefined,
          }),
        )
        close()
      }}
    />
  )
}

// ---------------------------------------------------------------- earlier days

const dayPage = 6
export function EarlierDays({ view, close }: { view: BacklinkView; close: () => void }) {
  const { t, locale, search, go } = usePage()
  const [page, setPage] = useState(1)
  const pick = (date: string | undefined) => {
    go('/backlinks', { ...search, blAt: date, blOpen: undefined, page: undefined })
    close()
  }
  const name = (module: BacklinkModule) =>
    module === 'links' ? t('b2SrcLinks') : t(reportNames[module])
  const last = Math.max(1, Math.ceil(view.states.length / dayPage))
  const at = Math.min(page, last)
  return (
    <Dialog title={t('b2HistoryTitle')} close={close} closeLabel={t('close')} dismissible settled>
      <div className="stack compact">
        <ul className="bl2-history">
          {at === 1 && (
            <li>
              <Button variant="ghost" aria-pressed={!search.blAt} onClick={() => pick(undefined)}>
                <strong>{t('b2Latest')}</strong>
                <span className="sub">{t('b2LatestHint')}</span>
              </Button>
            </li>
          )}
          {view.states.slice((at - 1) * dayPage, at * dayPage).map((state) => (
            <li key={state.date}>
              <Button
                variant="ghost"
                aria-pressed={search.blAt === state.date}
                onClick={() => pick(state.date)}
              >
                <strong>{longDay(state.date, locale)}</strong>
                <span className="sub">{state.modules.map(name).join(' · ')}</span>
              </Button>
            </li>
          ))}
        </ul>
        {view.states.length > dayPage && (
          <Pager
            page={at}
            pageSize={dayPage}
            total={view.states.length}
            sizes={[dayPage]}
            change={(next) => setPage(next.page)}
            text={pagerText(t, locale)}
          />
        )}
      </div>
    </Dialog>
  )
}

// Where the figures come from and how old they are, once at the bottom of every tab.
export function AreaStand({
  view,
  search,
  visits,
  days,
}: {
  view: BacklinkView | undefined
  search?: string | null | undefined
  visits?: string | null | undefined
  days: () => void
}) {
  const { t, locale } = usePage()
  const newest = Object.values(view?.modules ?? {})
    .toSorted()
    .at(-1)
  const today = new Date().toISOString().slice(0, 10)
  const parts = [
    newest ? t('lnStandLinks', { date: longDay(newest, locale) }) : t('lnStandNone'),
    search && t('lnStandSearch', { date: longDay(search, locale) }),
    visits &&
      t(visits >= today ? 'lnStandVisitsNow' : 'lnStandVisits', { date: longDay(visits, locale) }),
  ]
  return (
    <p className="page-stand">
      <span>{parts.filter(Boolean).join(', ')}</span>
      {!!view?.states.length && view.states.length > 1 && (
        <Button variant="link" onClick={days}>
          {t('lnDays', { count: number(view.states.length, locale) })}
        </Button>
      )}
    </p>
  )
}
