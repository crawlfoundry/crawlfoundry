import { useState, type ReactNode } from 'react'
import type { BacklinkCheck, BacklinkModule, BacklinkView } from '@crawlfoundry/contracts/backlinks'
import { Button, Dialog, HeadRoom, Loading, PageHeader, Pager } from '@crawlfoundry/ui'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { AutomationHeadControl } from './automation-tool.tsx'
import { usePage, type Search } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { useCommand } from './feature-state.tsx'
import { reportNames } from './market-report-data.ts'
import { euro } from './order-money.tsx'
import { pagerText } from './overview-pager.ts'
import { TargetChip, TargetField } from './target-field.tsx'
import { readEntry, targetSearch, type TargetEntry } from './target-search.ts'
import { useBinned } from './trash-api.ts'
import {
  backlinkSearch,
  longDay,
  number,
  scoreTone,
  useBacklinkChecks,
  useBacklinks,
  type BacklinkTarget,
} from './backlinks-state.ts'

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
  children,
}: {
  target: BacklinkTarget
  // Null on the page of the schedule, which is no tab.
  shown: AreaTab | null
  exporting?: (() => void) | undefined
  importing?: (() => void) | undefined
  looking: () => void
  // The main button.
  children?: ReactNode
}) {
  const { t, locale, site, search, go, href } = usePage()
  const views = { overview: undefined, links: 'links', chances: 'chances' } as const
  const address = (id: AreaTab) => backlinkSearch(search, { blView: views[id] })
  const icon = (name: 'globe' | 'document' | 'download', label: string, run: () => void) => (
    <Button
      variant="ghost"
      icon={name}
      className="icon-only"
      aria-label={label}
      title={label}
      onClick={run}
    />
  )
  return (
    <PageHeader<AreaTab>
      title={t('blTitle')}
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
          {!target.own && (
            <Button
              icon="close"
              className="bl2-at"
              title={t('lnBackHome', { domain: site.domain })}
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
            >
              <bdi>{target.domain}</bdi>
            </Button>
          )}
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
          {site.canStart && (
            <AutomationHeadControl tool="links" compactOnly activeView={shown === null} />
          )}
        </>
      }
      actions={
        <>
          {icon('globe', t('lnOther'), looking)}
          {importing && icon('document', t('lnImport'), importing)}
          <HeadRoom on={!!exporting}>
            {icon('download', t('klExport'), exporting ?? (() => undefined))}
          </HeadRoom>
          {children}
        </>
      }
    />
  )
}

// ---------------------------------------------------------------- another domain

const checkPage = 5
function EarlierChecks({ open }: { open: (check: BacklinkCheck) => void }) {
  const { t, locale } = usePage()
  const api = useBacklinks()
  const checks = useBacklinkChecks()
  const command = useCommand('backlinks-remove')
  const binned = useBinned()
  const [page, setPage] = useState(1)
  if (checks.isError) return <LoadProblem query={checks} />
  if (!checks.data) return <Loading label={t('loading')} />
  const { checks: list, canManage } = checks.data
  if (!list.length) return null
  const last = Math.max(1, Math.ceil(list.length / checkPage))
  const at = Math.min(page, last)
  return (
    <section className="ln-checks" aria-label={t('lnEarlier')}>
      <h3>{t('lnEarlier')}</h3>
      <ul>
        {list.slice((at - 1) * checkPage, at * checkPage).map((check) => (
          <li key={check.domain + check.date}>
            <Button variant="link" onClick={() => open(check)}>
              <bdi>{check.domain}</bdi>
            </Button>
            <span className="sub">
              {[
                longDay(check.date, locale),
                check.domains !== null && t('lnDomainCount', { count: check.domains }),
                check.costCents !== null && euro(check.costCents, locale),
              ]
                .filter(Boolean)
                .join(', ')}
            </span>
            {check.score === null ? (
              <span className="bl2-nil">–</span>
            ) : (
              <b className={'bl2-num ' + scoreTone(check.score)} title={t('b2Strength')}>
                {check.score}
              </b>
            )}
            {canManage && (
              <Button
                variant="ghost"
                icon="trash"
                className="icon-only"
                disabled={command.pending}
                title={t('lnRemoveCheck')}
                aria-label={t('b3RemoveCheck', {
                  domain: check.domain,
                  date: longDay(check.date, locale),
                })}
                onClick={() =>
                  command.run(
                    () => api.removeCheck({ domain: check.domain, date: check.date }),
                    ({ trash }) => {
                      binned({
                        kind: 'backlinks.snapshot',
                        entries: trash,
                        name: check.domain + ', ' + longDay(check.date, locale),
                        count: 1,
                      })
                      checks.refetch().catch(() => undefined)
                    },
                  )
                }
              />
            )}
          </li>
        ))}
      </ul>
      {list.length > checkPage && (
        <Pager
          page={at}
          pageSize={checkPage}
          total={list.length}
          sizes={[checkPage]}
          change={(next) => setPage(next.page)}
          text={pagerText(t, locale)}
        />
      )}
      {command.problem}
    </section>
  )
}

export function OtherDomain({ close }: { close: () => void }) {
  const { t, site, search, go } = usePage()
  const [entry, setEntry] = useState<TargetEntry>({ text: '' })
  const read = readEntry(entry)
  const show = (patch: Partial<Search>) => {
    go('/backlinks', backlinkSearch(search, { blAt: undefined, ...patch }))
    close()
  }
  return (
    <Dialog title={t('lnOther')} close={close} closeLabel={t('close')} dismissible>
      <form
        className="stack compact ln-other"
        onSubmit={(event) => {
          event.preventDefault()
          if (!read || read.refused) return
          const own = read.domain === marketDomain(site.domain)
          show({
            blDomain: own ? undefined : read.domain,
            ...targetSearch(read.target),
            // The overview counts the whole domain, a part shows in its lists.
            blView: read.target ? 'links' : undefined,
          })
        }}
      >
        <TargetField value={entry} change={setEntry} />
        <EarlierChecks
          open={(check) =>
            show({
              blDomain: check.own ? undefined : check.domain,
              ...targetSearch(undefined),
              blAt: check.latest ? undefined : check.date,
            })
          }
        />
        <div className="actions end">
          <Button onClick={close}>{t('cancel')}</Button>
          <Button type="submit" variant="primary" disabled={!read || read.refused}>
            {t('lnLook')}
          </Button>
        </div>
      </form>
    </Dialog>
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
