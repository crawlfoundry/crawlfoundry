import { useState } from 'react'
import type { AuditInsights } from '@crawlfoundry/contracts/audit-insights'
import type { Opportunity, PageScore } from '@crawlfoundry/contracts/agent/content'
import {
  Button,
  EmptyState,
  GhostChart,
  Loading,
  Panel,
  ScoreSlope,
  Segments,
  TimeChart,
} from '@crawlfoundry/ui'
import { usePageClicks } from './content-api.ts'
import {
  bandOf,
  clicksChange,
  Facts,
  missingText,
  scoreParts,
  useFigures,
  valuesOf,
  type Fact,
} from './content-parts.tsx'
import { SearchHint, useSearchSource } from './content-search-source.tsx'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'

type Span = '3m' | '6m' | '12m'
export type Insight = Extract<AuditInsights, { part: 'page' }>

function Clicks({ score }: { score: PageScore }) {
  const { t, locale } = usePage()
  const { number, day } = useFigures()
  const [span, setSpan] = useState<Span>('6m')
  const source = useSearchSource()
  const { query, reading } = usePageClicks(score.pageId, span)
  const { data } = query
  // The first week is usually cut, so it says less than it shows. The last one is still open.
  const weeks = (data?.weeks ?? []).filter(({ days }, i) => i > 0 || days === 7)
  const short = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' })
  function body() {
    if (query.isError) return <LoadProblem query={query} />
    if (!data || (reading && !weeks.length)) return <Loading label={t('coReadingClicks')} />
    if (weeks.length < 2)
      return (
        <EmptyState
          state="empty"
          backdrop={<GhostChart label={t('coClicks')} />}
          title={t('coNoCourse')}
          note={missingText(t, source.missing ? 'not_connected' : (data.missing ?? 'not_measured'))}
        />
      )
    return (
      <TimeChart
        title={t('coWeeklyClicks')}
        source="search"
        area
        legend={false}
        height={236}
        series={{
          label: t('coClicks'),
          points: weeks.map(({ from, days, clicks }) => ({
            date: from,
            value: days === 7 ? clicks : null,
            note: days === 7 ? undefined : t('coWeekOpen', { count: clicks }),
          })),
        }}
        display={(value) => number(value)}
        tick={(date) => short.format(new Date(date + 'T00:00:00Z'))}
        date={(date) => t('coWeekFrom', { date: day(date) })}
      />
    )
  }
  return (
    <Panel
      title={t('coWeeklyClicks')}
      tools={
        <Segments<Span>
          label={t('prLabel')}
          value={span}
          change={setSpan}
          options={(['3m', '6m', '12m'] as const).map((value) => ({
            value,
            label: t('coMonths', { count: parseInt(value) }),
          }))}
        />
      }
    >
      <div className="cx-course" aria-busy={reading}>
        {body()}
      </div>
      {weeks.length > 1 && data?.current && (
        <p className="cx-say">
          {t('coCourseSum', {
            ...{
              count: number(data.current.clicks),
              from: day(data.current.from),
              to: day(data.current.to),
            },
          })}
          {data.issue && ' ' + t('coCourseOld')}
        </p>
      )}
      <SearchHint search={source} />
    </Panel>
  )
}

// Every part before and today on one line.
function Slope({ score }: { score: PageScore }) {
  const { t } = usePage()
  const { day } = useFigures()
  const values = valuesOf(score.parts)
  const before = score.history.find((point) => point.score !== null)
  if (!before)
    return (
      <Panel title={t('coScore')}>
        <div className="cx-fill cx-calm">
          <b>{t('coNoEarlier')}</b>
          <p>{t('coNoEarlierText')}</p>
        </div>
      </Panel>
    )
  return (
    <Panel
      title={
        <>
          {t('coScore')} {before.score} <span aria-hidden="true">→</span>
          <span className="sr">{t('coUntil')}</span>{' '}
          <span className={'c-' + bandOf(score.score)}>{score.score ?? '–'}</span>
        </>
      }
      tools={<span className="sub">{t('coDatePair', { from: day(before.at), to: day(score.at) })}</span>}
    >
      <ScoreSlope
        parts={scoreParts.map((part) => ({
          ...{ id: part, name: t(`coPart_${part}`), was: before.values[part], now: values[part] },
          band: bandOf(values[part]),
        }))}
      />
    </Panel>
  )
}

// What the last two audits saw differently on this page.
function Changes({ insight, row }: { insight: Insight | undefined; row: Opportunity | undefined }) {
  const { t, site, openSite } = usePage()
  const { number, signed, day } = useFigures()
  const earlier = insight?.prior[0]
  const old = earlier?.page
  const items: Fact[] = []
  const add = (id: string, fact: Omit<Fact, 'id'>) => items.push({ id, ...fact })
  const change = clicksChange(row?.clicks ?? null, row?.clickHistory?.[0]?.clicks)
  if (change)
    add('clicks', {
      ...{ icon: 'chart', tone: change < 0 ? 'bad' : 'good', title: t('coClicks') },
      note: t('coThreeMonths'),
      value: signed(change) + ' %',
    })
  if (insight && old) {
    const { page } = insight
    if (old.status !== page.status)
      add('status', {
        ...{ icon: 'warning', tone: page.status === 200 ? 'good' : 'bad', title: t('statusHttp') },
        value: `${old.status ?? '–'} → ${page.status ?? '–'}`,
      })
    if (old.facts && page.facts && old.facts.title !== page.facts.title)
      add('title', {
        ...{ icon: 'edit', tone: 'none', title: t('coTitleChanged') },
        note: old.facts.title ?? t('coTitleMissing'),
      })
    const [was, now] = [old.facts?.content?.words, page.facts?.content?.words]
    if (was !== undefined && now !== undefined && was !== now)
      add('words', {
        ...{ icon: 'rows', tone: 'none', title: t('coLength') },
        note: t('coFromTo', { from: number(was), to: number(now) }),
        value: t('coWordsChange', { count: signed(now - was) }),
      })
    if (old.incoming !== page.incoming)
      add('links', {
        ...{ icon: 'link', tone: page.incoming > old.incoming ? 'good' : 'warn' },
        title: t('coLinksIn'),
        note: t('coFromTo', { from: number(old.incoming), to: number(page.incoming) }),
        value: signed(page.incoming - old.incoming),
      })
    if (page.facts && old.facts) {
      const fresh = page.issues.filter((rule) => !old.issues.includes(rule))
      const solved = old.issues.filter((rule) => !page.issues.includes(rule))
      const names = (rules: typeof fresh) =>
        rules
          .slice(0, 3)
          .map((rule) => t(rule))
          .join(', ')
      if (fresh.length)
        add('fresh', {
          ...{ icon: 'warning', tone: 'warn', title: t('coNewFindings', { count: fresh.length }) },
          note: names(fresh),
        })
      if (solved.length)
        add('solved', {
          ...{ icon: 'done', tone: 'good', title: t('coSolvedFindings', { count: solved.length }) },
          note: names(solved),
        })
    }
  }
  return (
    <Panel
      title={t('coChanges')}
      tools={
        earlier && (
          <span className="sub">
            {t('coSinceDay', { date: day(new Date(earlier.run.checkedAt).toISOString()) })}
          </span>
        )
      }
    >
      <div className="cx-fill">
        {items.length ? (
          <Facts items={items} />
        ) : (
          <div className="cx-calm">
            <b>{t(old ? 'coNoChanges' : 'coNoEarlier')}</b>
            <p>{t(old ? 'coNoChangesText' : 'coNoEarlierText')}</p>
          </div>
        )}
      </div>
      {earlier && insight && (
        <div className="cx-foot">
          <Button
            icon="history"
            onClick={() =>
              openSite(site, '/audit', {
                ...{ ansicht: 'vergleich', entry: earlier.run.auditId, report: insight.auditId },
              })
            }
          >
            {t('coCompareAudits')}
          </Button>
        </div>
      )}
    </Panel>
  )
}

export function Course({
  score,
  row,
  insight,
}: {
  score: PageScore
  row: Opportunity | undefined
  insight: Insight | undefined
}) {
  return (
    <>
      <Clicks score={score} />
      <div className="cx-cols">
        <Slope score={score} />
        <Changes {...{ insight, row }} />
      </div>
    </>
  )
}
