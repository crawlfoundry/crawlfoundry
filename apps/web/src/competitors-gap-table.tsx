import { useEffect, useState } from 'react'
import { Button, DataTable, Icon, Notice, Pager, YearBars, type Column } from '@crawlfoundry/ui'
import type { Intent } from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import { formatDay } from './analytics-labels.ts'
import { BackToList, Duo, useOpened } from './backlinks-duo.tsx'
import { pathOf } from './backlinks-rows.tsx'
import { Mark } from './competitors-chart.tsx'
import { keywordGapRows, type KeywordGapRow, type Side } from './competitors-data.ts'
import { gapLines, newestGap } from './competitors-gap.tsx'
import { FetchButton, useGapSummary, type Shared } from './competitors-parts.tsx'
import { cpcText, Difficulty } from './keyword-discovery-table.tsx'
import { AdoptionNote, useAdoption, type AdoptionState } from './keyword-window.tsx'
import type { Label } from './messages.ts'
import { pagerText } from './overview-pager.ts'
import { monthName, monthYear } from './search-trends-data.ts'
import { boughtOn } from './supplier-reading.ts'
import { OriginFigure } from './supplier-value.tsx'

// The keyword gap: keywords the rivals rank for and the own website lacks. What is known about
// one stands beside the list.

const wants = {
  informational: 'caWantsAnswer',
  navigational: 'caWantsBrand',
  commercial: 'caWantsCompare',
  transactional: 'caWantsBuy',
} as const satisfies Record<Intent, Label>

export function KeywordGapTable({ shared }: { shared: Shared }) {
  const { t, locale, search, go, path } = usePage()
  const { fmt } = shared
  const summary = useGapSummary(shared)
  const adoption = useAdoption(shared.market)
  const list = shared.sides.slice(1)
  const rows = keywordGapRows(
    shared.keywordGaps,
    list.map((side) => side.host),
  )
  const at = rows.findIndex((row) => row.phrase === search.cpOpen)
  const open = rows[at]
  const { pick, close, box } = useOpened(open?.phrase, (cpOpen, replace) =>
    go(path, { ...search, cpOpen }, replace),
  )
  const [size, setSize] = useState(10)
  const [page, setPage] = useState(() => Math.floor(Math.max(0, at) / 10) + 1)
  const lines = gapLines(shared, shared.gapDomain, list)
  const date = newestGap(shared.keywordGaps)
  if (shared.gapProblem) return <section className="panel ca-table-card">{shared.gapProblem}</section>
  const columns: Column<KeywordGapRow>[] = [
    {
      ...{ id: 'keyword', title: t('caKeyword'), mobile: true },
      sort: (row) => row.phrase.toLocaleLowerCase(locale),
      display: (row) => (
        <Button
          variant="link"
          className="ln-open"
          data-row={row.phrase}
          aria-expanded={row === open}
          aria-controls={row === open ? 'ln-side' : undefined}
          onClick={() => pick(row.phrase)}
        >
          <bdi>{row.phrase}</bdi>
        </Button>
      ),
    },
    {
      ...{ id: 'volume', title: t('caVolume'), mobile: true, numeric: true },
      sort: (row) => row.volume ?? -1,
      display: (row) => (
        <OriginFigure field="volume" source={boughtOn(row.volumeDay)}>
          {fmt.int(row.volume)}
        </OriginFigure>
      ),
    },
    {
      ...{ id: 'difficulty', title: t('caDifficulty'), mobile: true },
      sort: (row) => row.stats?.difficulty ?? 101,
      display: ({ stats }) =>
        stats?.difficulty == null ? '–' : <Difficulty value={Math.round(stats.difficulty)} />,
    },
  ]
  const fetched = list.some((side) => shared.keywordGaps.has(side.host))
  return (
    <section className="panel ca-table-card ca-keyword-gap ln-area" aria-label={t('caKeywordGap')}>
      <header className="panel-title ca-toolbar">
        <h2>{t('caKeywordGap')}</h2>
        <span className="ca-note">
          {date
            ? t('caKeywordGapNote', {
                count: rows.length,
                date: t('caAsOf', { date: formatDay(date, locale, false) }),
              })
            : t('caKeywordGapIntro')}
          {[...shared.keywordGaps].map(
            ([host, gap]) =>
              gap.partial && (
                <span key={host}>
                  {' '}
                  · {host} {summary(gap)}
                </span>
              ),
          )}
        </span>
        <span className="ca-grow" />
        {lines.length > 0 && (
          <FetchButton
            shared={shared}
            lines={lines}
            domain={t('caKeywordGap')}
            label={fetched ? t('caLinkGapMore', { count: lines.length }) : t('caKeywordGapFetch')}
          />
        )}
      </header>
      {rows.length ? (
        <>
          <Duo
            open={open?.phrase}
            long={size > 10}
            box={box}
            close={close}
            list={
              <>
                <div className="ln-table">
                  <DataTable
                    caption={t('caKeywordGap')}
                    rows={rows}
                    columns={columns}
                    identify={(row) => row.phrase}
                    marked={(row) => row === open}
                    pick={(row) => pick(row.phrase)}
                    page={{ number: page, size }}
                    empty={null}
                  />
                </div>
                <div className="ln-list-foot">
                  <Pager
                    page={page}
                    pageSize={size}
                    total={rows.length}
                    sizes={[10, 25, 50]}
                    change={(next) => {
                      setPage(next.page)
                      setSize(next.pageSize)
                    }}
                    text={pagerText(t, locale)}
                  />
                </div>
              </>
            }
            side={
              open && (
                <GapPane {...{ row: open, shared, sides: list, adoption, close }} key={open.phrase} />
              )
            }
          />
          <AdoptionNote state={adoption} floating />
        </>
      ) : (
        <div className="ca-pad">
          <Notice
            icon="search"
            title={t(date ? 'caKeywordGapEmpty' : 'caKeywordGapNone')}
            description={t('caKeywordGapHint')}
          />
        </div>
      )}
    </section>
  )
}

function GapPane({
  row,
  shared,
  sides,
  adoption,
  close,
}: {
  row: KeywordGapRow
  shared: Shared
  sides: Side[]
  adoption: AdoptionState
  close: () => void
}) {
  const { t, locale, site, openSite } = usePage()
  const { phrase, stats, volume, volumeDay, rivals } = row
  const { check, saved, allowed, pending } = adoption
  const kept = saved.get(phrase) ?? false
  // The mark of a keyword that is saved already.
  useEffect(() => {
    if (allowed) check([phrase])
  }, [allowed, check, phrase])
  const plans = site.canStart && site.modules?.includes('content')
  return (
    <section className="ln-side" id="ln-side" aria-label={phrase}>
      <header className="ln-side-head">
        <BackToList close={close} />
        <div className="ln-side-name">
          <h2>
            <span className="ln-clip" title={phrase}>
              {phrase}
            </span>
          </h2>
          <span className="ln-line sub">
            {t(stats?.intent ? wants[stats.intent] : 'caWantsUnknown')}
          </span>
        </div>
        <div className="ln-side-acts ln-shut">
          <Button
            variant="ghost"
            icon="close"
            className="icon-only"
            title={t('close')}
            aria-label={t('close')}
            onClick={close}
          />
        </div>
      </header>
      <dl className="ln-facts ln-pad">
        <div>
          <dt>{t('caVolume')}</dt>
          <dd>
            <OriginFigure field="volume" source={boughtOn(volumeDay)}>
              {shared.fmt.int(volume)}
            </OriginFigure>
          </dd>
        </div>
        <div>
          <dt>{t('caDifficulty')}</dt>
          <dd>
            {stats?.difficulty == null ? '–' : <Difficulty value={Math.round(stats.difficulty)} />}
          </dd>
        </div>
        <div>
          <dt>{t('dvsPrice')}</dt>
          <dd>
            <OriginFigure field="cpc" source={stats?.cpc ? boughtOn(volumeDay) : undefined}>
              {cpcText(stats?.cpc ?? null, locale)}
            </OriginFigure>
          </dd>
        </div>
      </dl>
      <Year trend={stats?.trend ?? []} />
      <h3 className="ln-more">{t('caRankingPages')}</h3>
      <ul className="ln-cards ca-gap-pages">
        {rivals
          .toSorted((a, b) => a.position - b.position)
          .map(({ host, position, url }) => (
            <li key={host}>
              <b className={position <= 3 ? 'good' : undefined}>
                <span className="sr">{t('caPosition')} </span>
                {position}
              </b>
              <Mark side={sides.find((side) => side.host === host)!} />
              <span>
                <bdi className="ln-clip">{host}</bdi>
                {url && (
                  <a
                    className="ln-clip"
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={url}
                  >
                    <Icon name="external" />
                    {pathOf(url)}
                  </a>
                )}
              </span>
            </li>
          ))}
      </ul>
      {(allowed || plans) && (
        <footer className="ln-side-foot">
          <span className="ln-side-acts">
            {allowed && (
              <Button
                icon={pending ? 'loading' : kept ? 'done' : 'bookmark'}
                disabled={pending || kept}
                onClick={() =>
                  adoption.add(
                    [phrase],
                    { type: 'save' },
                    { clear: () => undefined, restore: () => undefined },
                  )
                }
              >
                {t(kept ? 'caKept' : 'caKeep')}
              </Button>
            )}
            {plans && (
              <Button
                variant="primary"
                icon="pages"
                onClick={() => openSite(site, '/content', { coView: 'planning', term: phrase })}
              >
                {t('caPlanContent')}
              </Button>
            )}
          </span>
        </footer>
      )}
    </section>
  )
}

// The searches of the last twelve months in the order of the calendar, the strongest marked.
function Year({ trend }: { trend: { month: string; volume: number }[] }) {
  const { t, locale } = usePage()
  const last = trend.slice(-12)
  const top = last.toSorted((a, b) => b.volume - a.volume)[0]
  if (!top?.volume) return null
  const name = (month: string) => monthYear(month.slice(0, 7), locale)
  const value = (month: { volume: number }) => month.volume.toLocaleString(locale)
  const peak = t('caYearPeak', { month: name(top.month), value: value(top) })
  return (
    <div className="ca-gap-year">
      <h3>
        {t('caYear')}
        <span className="sub">{peak}</span>
      </h3>
      <YearBars
        label={peak}
        months={Array.from({ length: 12 }, (_, i) => {
          const number = String(i + 1).padStart(2, '0')
          const month = last.find((item) => item.month.slice(5, 7) === number)
          return {
            ...{
              key: number,
              name: monthName('2026-' + number, locale, 'narrow'),
              marked: month === top,
            },
            value: month ? Math.round((100 * month.volume) / top.volume) : 0,
            title: month ? name(month.month) + ': ' + value(month) : t('caMonthMissing'),
          }
        })}
      />
    </div>
  )
}
