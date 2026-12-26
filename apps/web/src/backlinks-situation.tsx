import { useMemo, useState, type ReactNode } from 'react'
import type {
  BacklinkLinkRow,
  BacklinkModule,
  BacklinkPrices,
  BacklinkTableName,
  BacklinkView,
} from '@crawlfoundry/contracts/backlinks'
import { marketDomain } from '@crawlfoundry/contracts/market-domain'
import { targetText } from '@crawlfoundry/contracts/market-target'
import { TargetChip, TargetField, Whole } from './target-field.tsx'
import { readEntry, targetSearch, type TargetEntry } from './target-search.ts'
import { Button, Dialog, Icon, Loading, PageHeader, Select } from '@crawlfoundry/ui'
import { usePage, type Search } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { euro } from './order-money.tsx'
import { reportNames } from './market-report-data.ts'
import { SecondLinksOrder, useSecondLinks, withView, type SecondLinks } from './backlinks-second.tsx'
import { firstDay, FromFirst } from './supplied-title.tsx'
import { CourseCard, LinkMap, RivalsCard, ScoreCard } from './backlinks-charts.tsx'
import { ExportSituation } from './backlinks-export.tsx'
import { BacklinkList, DomainDetail, LinkDetail } from './backlinks-tables.tsx'
import {
  backlinkSearch,
  longDay,
  number,
  tableSearch,
  useBacklinkPrices,
  useBacklinkTarget,
  useBacklinkView,
  useSearchPages,
  type BacklinkTarget,
} from './backlinks-state.ts'
import {
  courseModules,
  sum,
  type Fetch,
  useFetch,
  FetchButton,
  ReviewDialog,
  missingParts,
  FillLine,
  moduleName,
  dailyParts,
} from './backlinks-purchase.tsx'
import {
  SourcesCard,
  type Step,
  NextSteps,
  TargetPages,
  AnchorsCard,
  FeaturesCard,
  signalsReady,
  SignalsCard,
  AuthorityCard,
  OriginCard,
  More,
  Ghost,
} from './backlinks-cards.tsx'
import { checkedTable } from './export-backlinks.ts'
import { useTargetLinks } from './backlinks-target.tsx'
import { TargetFetch } from './target-fetch.tsx'

const tableTitles = {
  domains: 'b2Table_domains',
  links: 'b2Table_links',
  anchors: 'b2Table_anchors',
  pages: 'b2Table_pages',
} as const

const backlinkTables = ['links', 'domains', 'anchors', 'pages'] as const satisfies BacklinkTableName[]

const tableModules = {
  domains: 'referrers',
  links: 'links',
  anchors: 'anchors',
  pages: 'linkPages',
} as const satisfies Record<BacklinkTableName, BacklinkModule>

// A row of cards of equal height. Cards without data leave no hole.
function Row({ children, wide }: { children: ReactNode[]; wide?: boolean }) {
  const shown = children.filter(Boolean)
  if (!shown.length) return null
  return (
    <div className={'bl2-row n' + shown.length + (wide && shown.length === 2 ? ' wide' : '')}>
      {shown}
    </div>
  )
}

function EmptyStart({
  fetch,
  own,
  domain,
  have,
  withheld,
}: {
  fetch: Fetch
  own: boolean
  domain: string
  have: BacklinkView['modules']
  // Some lists are saved but closed, so nothing here says that there are none.
  withheld: boolean
}) {
  const { t, locale } = usePage()
  const days = Object.values(have).toSorted()
  const newest = days.at(-1)
  const cards = [
    ['b3Course', 'line'],
    ['b2Strength', 'gauge'],
    ['b2Map', 'dots'],
    ['b2Rivals', 'line'],
    ['b2TargetPages', 'list'],
    ['b2Anchors', 'stack'],
    ['b2Features', 'stack'],
    ['b2Authority', 'bars'],
    ['b2Origin', 'list'],
  ] as const
  return (
    <section className="panel bl2-card bl2-empty-start">
      <header className="panel-title">
        <h2>{t(own && !withheld ? 'b2EmptyTitle' : 'b2EmptyForeign', { domain })}</h2>
        <span className="sub bl2-note">{t('b2PreviewLead')}</span>
      </header>
      <div className="bl2-body">
        <ul className="bl2-preview">
          {cards.map(([title, kind]) => (
            <li key={title}>
              <strong>{t(title)}</strong>
              <Ghost kind={kind} />
            </li>
          ))}
        </ul>
      </div>
      <footer className="bl2-foot bl2-empty-action">
        <Icon name="wallet" />
        <span>
          {fetch.reason ??
            (withheld && !fetch.parts.length
              ? t('b2EmptyLead')
              : t('b2EmptyPrice', { price: euro(fetch.total, locale) }))}
        </span>
        {newest && (
          <span className="sub">
            {t('b2HaveParts', { count: days.length, date: longDay(newest, locale) })}
          </span>
        )}
      </footer>
    </section>
  )
}

function DomainChoice({
  target,
  rivals,
  other,
}: {
  target: BacklinkTarget
  rivals: string[]
  other: () => void
}) {
  const { t, site, search, go } = usePage()
  const home = marketDomain(site.domain)
  const list = [...new Set([home, ...(target.own ? [] : [target.domain]), ...rivals])]
  return (
    <Select
      label={t('b2DomainChoice')}
      className="select bl2-domain"
      value={target.domain}
      options={[
        ...list.map((domain) => ({
          value: domain,
          label: domain === home ? t('b2OwnSite', { domain }) : domain,
        })),
        { value: '+', label: t('tgOther') },
      ]}
      change={(value) => {
        if (value === '+') return other()
        go(
          '/backlinks',
          backlinkSearch(search, {
            blDomain: value,
            blAt: undefined,
            blTable: search.blTable,
          }),
        )
      }}
    />
  )
}

function OtherDomain({ close }: { close: () => void }) {
  const { t, search, go } = usePage()
  const [entry, setEntry] = useState<TargetEntry>({ text: '' })
  const read = readEntry(entry)
  return (
    <Dialog title={t('tgCheck')} close={close} closeLabel={t('close')} dismissible>
      <form
        className="bl2-other"
        onSubmit={(e) => {
          e.preventDefault()
          if (!read || read.refused) return
          go(
            '/backlinks',
            backlinkSearch(search, {
              blDomain: read.domain,
              ...targetSearch(read.target),
              blAt: undefined,
              // The overview counts the whole domain, a part shows in its lists.
              blTable: read.target && (search.blTable ?? 'links'),
            }),
          )
          close()
        }}
      >
        <TargetField value={entry} change={setEntry} />
        <p className="sub">{t('b2OtherHint')}</p>
        <div className="bl2-detail-actions">
          <Button onClick={close}>{t('cancel')}</Button>
          <Button type="submit" variant="primary" disabled={!read || read.refused}>
            {t('b2Check')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

function HistoryDialog({ view, close }: { view: BacklinkView; close: () => void }) {
  const { t, locale, search, go } = usePage()
  const pick = (date: string | undefined) => {
    go('/backlinks', backlinkSearch(search, { blAt: date }))
    close()
  }
  const name = (m: BacklinkModule) => (m === 'links' ? t('b2SrcLinks') : t(reportNames[m]))
  return (
    <Dialog title={t('b2HistoryTitle')} close={close} closeLabel={t('close')} dismissible>
      <ul className="bl2-history">
        <li>
          <Button variant="ghost" aria-pressed={!search.blAt} onClick={() => pick(undefined)}>
            <strong>{t('b2Latest')}</strong>
            <span className="sub">{t('b2LatestHint')}</span>
          </Button>
        </li>
        {view.states.map((state) => (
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
    </Dialog>
  )
}

export function BacklinkSituation() {
  const { t, locale, site, search, go } = usePage()
  const target = useBacklinkTarget()
  const view = useBacklinkView(target)
  const prices = useBacklinkPrices(target.domain, true)
  const { refetch } = view
  const refresh = useMemo(
    () => () => {
      refetch().catch(() => undefined)
    },
    [refetch],
  )
  const fetch = useFetch(target, prices.data, refresh, undefined, view.data)
  const links = useTargetLinks(target, prices.data?.market)
  const data = view.data
  const second = withView(useSecondLinks(target), data)
  const [dialog, setDialog] = useState<'other' | 'history' | 'export'>()
  const [domain, setDomain] = useState<string>()
  const [link, setLink] = useState<BacklinkLinkRow>()
  // Parts other areas brought in stay a hint until this page fetched on its own.
  const bare = data && (Object.keys(data.modules).length === 0 || data.opened === null)
  const empty = bare && !second?.has
  // Without data of the whole domain the saved lists of the part are the page.
  const partOnly = empty && links.documents.length > 0
  const table = search.blTable ?? (partOnly ? 'links' : undefined)
  const open = (name: BacklinkTableName, patch: Partial<Search> = {}) =>
    go('/backlinks', tableSearch(search, name, patch))
  const home = () => go('/backlinks', backlinkSearch(search, {}))
  const rivals = data?.rivals.filter((r) => !r.own).map((r) => r.domain) ?? []
  const views = target.part && {
    label: t('tgViews', { target: targetText(target.domain, target.part) }),
    items: [
      ...(partOnly ? [] : [{ id: 'overview' as const, label: t('tgOverview') }]),
      ...backlinkTables.map((id) => ({ id, label: t(tableTitles[id]) })),
    ],
    selected: table ?? ('overview' as const),
    change: (id: BacklinkTableName | 'overview') => (id === 'overview' ? home() : open(id)),
    more: t('more'),
  }
  const header = (output: ReactNode = null) => (
    <PageHeader
      lead={
        <Button
          variant="ghost"
          icon="left"
          className="bl2-back"
          onClick={table && !partOnly ? home : () => go('/backlinks', {})}
        >
          {t('blTitle')}
        </Button>
      }
      title={
        table ? (
          t(tableTitles[table])
        ) : (
          <span className="bl2-title">
            <bdi>{target.domain}</bdi>
            {target.own && <span className="bl3-own">{t('b3OwnSite')}</span>}
          </span>
        )
      }
      tabs={views}
      context={
        <>
          {table && <DomainChoice target={target} rivals={rivals} other={() => setDialog('other')} />}
          <TargetChip
            domain={target.domain}
            target={target.part}
            clear={() =>
              go(
                '/backlinks',
                backlinkSearch(search, { ...targetSearch(undefined), blTable: search.blTable }),
              )
            }
          />
          {target.at && (
            <Button
              icon="close"
              className="bl2-at"
              title={t('b2BackToLatest')}
              onClick={() => go('/backlinks', backlinkSearch(search, { blAt: undefined }))}
            >
              {t('b2StandShort', { date: longDay(target.at, locale) })}
            </Button>
          )}
        </>
      }
      actions={
        <>
          {output}
          {links.used ? (
            <TargetFetch lists={links} buy={links.buy} />
          ) : empty && second?.leading === 'seranking' && site.canStart ? (
            // The first fetch goes to the supplier that leads.
            <SecondLinksOrder second={second} kind="first" />
          ) : second?.renews === 'seranking' && !second.held ? null : (
            // It renews the first supplier. The button keeps its place while the other one is shown.
            <FetchButton fetch={second?.renews === 'seranking' ? { ...fetch, canBuy: false } : fetch} />
          )}
        </>
      }
    />
  )
  const overlays = (
    <>
      <ReviewDialog fetch={fetch} />
      {links.dialog}
      {dialog === 'other' && <OtherDomain close={() => setDialog(undefined)} />}
      {dialog === 'export' && <ExportSituation target={target} close={() => setDialog(undefined)} />}
      {dialog === 'history' && data && <HistoryDialog view={data} close={() => setDialog(undefined)} />}
      {domain && (
        <DomainDetail
          target={target}
          domain={domain}
          close={() => setDomain(undefined)}
          links={(d) => {
            setDomain(undefined)
            open('links', { blText: d, filter: undefined, page: undefined })
          }}
          check={(d) => {
            setDomain(undefined)
            go('/backlinks', backlinkSearch(search, { blDomain: d, blAt: undefined }))
          }}
        />
      )}
      {link && (
        <LinkDetail
          row={link}
          close={() => setLink(undefined)}
          narrow={(text) => {
            setLink(undefined)
            open('links', { blText: text, page: undefined })
          }}
        />
      )}
    </>
  )
  if (table)
    return (
      <div className="stack bl2">
        <BacklinkList
          key={table}
          header={header}
          target={target}
          table={table}
          withheld={!!prices.data?.withheld.includes(tableModules[checkedTable(table, target.part)])}
          links={links}
          second={second}
          openDomain={setDomain}
          openLink={setLink}
        />
        {overlays}
      </div>
    )
  if (view.isError)
    return (
      <div className="stack bl2">
        {header()}
        <LoadProblem query={view} />
      </div>
    )
  // The start page would flash up before the saved lists of the part are known.
  if (!data || (empty && target.part && (prices.isPending || links.loading)))
    return (
      <div className="stack bl2">
        {header()}
        <Loading label={t('loading')} />
      </div>
    )
  const sources = (
    <SourcesCard
      key="sources"
      fetch={fetch}
      view={data}
      prices={prices}
      history={() => setDialog('history')}
      other={() => setDialog('other')}
    />
  )
  if (empty)
    return (
      <div className="stack bl2">
        {header()}
        <Row wide>
          {[
            <EmptyStart
              key="start"
              fetch={fetch}
              own={target.own}
              domain={target.domain}
              have={data.modules}
              withheld={!!prices.data?.withheld.length}
            />,
            sources,
          ]}
        </Row>
        {overlays}
      </div>
    )
  return (
    <div className="stack bl2">
      {header(
        (data.modules.referrers ||
          (target.part && (data.modules.links || links.documents.length > 0))) && (
          <Button icon="download" onClick={() => setDialog('export')}>
            {t('klExport')}
          </Button>
        ),
      )}
      <SituationSections
        target={target}
        data={data}
        fetch={fetch}
        prices={prices.data}
        side={sources}
        second={second}
      />
      {overlays}
    </div>
  )
}

// The situation of one domain below a header: trend, strength, link map, next steps,
// competitors, target pages, anchors, signals, authority and origin. The own website's
// entry shows the same sections below its merged list (docs/backlinks.md).
export function SituationSections({
  target,
  data,
  fetch,
  prices,
  side,
  second,
}: {
  target: BacklinkTarget
  data: BacklinkView
  fetch: Fetch
  prices: BacklinkPrices | undefined
  side?: ReactNode
  second?: SecondLinks | undefined
}) {
  const { t, locale, search: chosen, go } = usePage()
  // The cards count the whole domain, so whatever they open shows the whole domain too.
  const search = { ...chosen, ...targetSearch(undefined) }
  const pages = useSearchPages(target.span, target.own && !!data.pages.length)
  const [domain, setDomain] = useState<string>()
  const open = (name: BacklinkTableName, patch: Partial<Search> = {}) =>
    go('/backlinks', tableSearch(search, name, patch))
  const unlinked =
    pages instanceof Map && data.linked.length
      ? [...pages.entries()].filter(([key, page]) => page.clicks > 0 && !data.linked.includes(key))
      : []
  const stepGo = {
    lost: () => open('domains', { filter: 'lost' }),
    broken: () => open('pages', { filter: 'broken' }),
    spam: () => open('domains', { filter: 'spam' }),
  }
  const steps: Step[] = [
    ...data.steps.flatMap((step): Step[] =>
      step.id === 'unlinked'
        ? []
        : step.count === 0
          ? []
          : [
              {
                id: step.id,
                mark: step.id === 'lost' ? 'lost' : step.id === 'spam' ? 'spam' : 'warn',
                title: t(
                  step.id === 'lost'
                    ? 'b2StepLost'
                    : step.id === 'broken'
                      ? 'b2StepBroken'
                      : 'b2StepSpam',
                ),
                detail:
                  step.id === 'lost' && !step.detail
                    ? ''
                    : t(
                        step.id === 'lost'
                          ? 'b2StepLostHint'
                          : step.id === 'broken'
                            ? 'b2StepBrokenHint'
                            : 'b2StepSpamHint',
                        {
                          count: number(step.detail, locale),
                        },
                      ),
                count: step.count,
                go: stepGo[step.id],
              },
            ],
    ),
    ...(unlinked.length
      ? [
          {
            id: 'unlinked',
            mark: 'new' as const,
            title: t('b2StepUnlinked'),
            detail: t('b2StepUnlinkedHint'),
            count: unlinked.length,
            go: () => go('/backlinks', { ansicht: 'seiten', zeit: search.zeit }),
          },
        ]
      : []),
  ]
  const act = (action: NonNullable<BacklinkView['score']>['action']) => {
    if (action === 'fixBrokenTargets') return open('pages', { filter: 'broken' })
    if (action === 'reviewSpam') return open('domains', { filter: 'spam' })
    if (action === 'stopLosses') return open('domains', { filter: 'lost' })
    if (action === 'diversifyAnchors') return open('anchors', { filter: 'topic' })
    if (action === 'keepMomentum') return open('domains', { filter: 'new' })
    if (action === 'buildAuthority') return open('domains', { filter: 'strong' })
    return go('/backlinks', { ansicht: 'seiten', zeit: search.zeit })
  }
  const missing = missingParts(data, prices)
  const daily = dailyParts(data, prices)
  const fill = daily.length ? (
    <FillLine view={data} fetch={fetch} parts={daily} daily />
  ) : (
    <FillLine
      view={data}
      fetch={fetch}
      parts={missing.filter((p) => p.domain === data.domain && courseModules.has(p.module))}
      daily={false}
    />
  )
  if (missing.length && fetch.canBuy)
    steps.unshift({
      id: 'missing',
      mark: 'warn',
      title: t('b2StepMissing'),
      detail: [...new Set(missing.map((p) => moduleName(p.module, t)))].join(', '),
      count: missing.length,
      value: euro(sum(missing), locale),
      go: () => fetch.start(missing, 'fill'),
    })
  const hasDomains = !!data.modules.referrers
  const hasLinks = !!data.modules.links
  return (
    <FromFirst value={firstDay(second)}>
      <Whole on={!!target.part}>
        <Row wide>
          {[
            // Both cards keep their place while the parts of a fetch arrive.
            <CourseCard key="course" view={data} fill={fill} second={second} />,
            <ScoreCard key="score" score={data.score} act={act} />,
          ]}
        </Row>
        {/* The map keeps its place while referring domains arrive, the steps stay beside it. */}
        <div className="bl2-row wide n2">
          <LinkMap view={data} open={setDomain} />
          {side ? (
            <div className="bl2-column">
              {side}
              <NextSteps steps={steps} />
            </div>
          ) : (
            <NextSteps steps={steps} />
          )}
        </div>
        <Row>
          {[
            data.rivals.length > 1 ? (
              <RivalsCard
                key="rivals"
                view={data}
                gap={<More label={t('b2CompareRivals')} go={() => go('/domains', {})} />}
              />
            ) : null,
            data.pages.length ? (
              <TargetPages
                key="pages"
                view={data}
                pages={pages}
                more={
                  unlinked.length ? (
                    <More
                      label={t('b2UnlinkedMore', { count: unlinked.length })}
                      go={() => go('/backlinks', { ansicht: 'seiten', zeit: search.zeit })}
                    />
                  ) : (
                    <More label={t('b2AllPages')} go={() => open('pages')} />
                  )
                }
              />
            ) : null,
          ]}
        </Row>
        <Row>
          {[
            data.anchors ? (
              <AnchorsCard
                key="anchors"
                anchors={data.anchors}
                open={(filter) => open('anchors', { filter })}
              />
            ) : null,
            data.features ? (
              <FeaturesCard
                key="features"
                features={data.features}
                more={
                  hasLinks ? (
                    <More
                      label={t('b2AllLinks', { count: number(data.features.links, locale) })}
                      go={() => open('links')}
                    />
                  ) : null
                }
              />
            ) : null,
            signalsReady(data) ? <SignalsCard key="signals" view={data} /> : null,
          ]}
        </Row>
        <Row>
          {[
            data.authority ? (
              <AuthorityCard
                key="authority"
                authority={data.authority}
                more={
                  hasDomains ? (
                    <More
                      label={t('b2StrongDomainsMore')}
                      go={() => open('domains', { filter: 'strong' })}
                    />
                  ) : null
                }
              />
            ) : null,
            data.origin ? <OriginCard key="origin" origin={data.origin} /> : null,
          ]}
        </Row>
        {domain && (
          <DomainDetail
            target={{ ...target, part: undefined }}
            domain={domain}
            close={() => setDomain(undefined)}
            links={(d) => {
              setDomain(undefined)
              open('links', { blText: d, filter: undefined, page: undefined })
            }}
            check={(d) => {
              setDomain(undefined)
              go('/backlinks', backlinkSearch(search, { blDomain: d, blAt: undefined }))
            }}
          />
        )}
      </Whole>
    </FromFirst>
  )
}
