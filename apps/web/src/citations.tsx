import './overview-ai.css'
import './citations.css'
import { useState } from 'react'
import {
  Button,
  CardEmpty,
  EmptyState,
  GhostChart,
  GhostGrid,
  GhostKpis,
  GhostTable,
  Loading,
  PageHeader,
  Panel,
  TimeChart,
} from '@crawlfoundry/ui'
import type { VisibilityCitations } from '@crawlfoundry/contracts/visibility-citations'
import { pointLabel } from './analytics-labels.ts'
import { RequestError } from './api.ts'
import {
  answerPeriod,
  citationQuery,
  coursePoints,
  percent,
  shownGroups,
  type Listed,
} from './citations-data.ts'
import { OriginPicker } from './citations-parts.tsx'
import { CitationTable } from './citations-table.tsx'
import { usePage, type Search } from './context.ts'
import { useLocked } from './empty-state-owner.tsx'
import { LoadProblem } from './evidence.tsx'
import { useSiteQuery } from './feature-state.tsx'
import { Delta, Figure } from './overview-ai-parts.tsx'
import { SpanPicker } from './period-header.tsx'
import type { Translate } from './messages.ts'

export function Citations({ t }: { t: Translate }) {
  const { client, site, search, go } = usePage()
  const query = citationQuery(search, answerPeriod(search.zeit))
  const page = Math.max(1, search.page ?? 1)
  const size = Number(search.ztSize ?? 10) as 10 | 25 | 50 | 100
  const [exporting, setExporting] = useState<'head' | 'picked'>()
  // Only the other view starts anew. Everything else keeps the table, and with it the search field
  // and its focus, until the new rows arrive.
  const listed = { ...query, page, size, part: 'list' }
  const result = useSiteQuery(
    ['visibility-citations', query.view, listed],
    async (signal) => {
      const data = await client.citations({ ...query, page, size }, signal)
      if (data.workspaceId !== site.workspaceId) throw new RequestError('proxy')
      return data
    },
    true,
    (data) => data.counting,
  )
  // Every other choice starts again on the first page.
  const change = (patch: Partial<Search>) =>
    go('/ki/zitate', { ...search, page: undefined, ...patch }, true)
  const data = result.data
  const measured = !!data?.answers || !!data?.origins.length
  return (
    <div className="stack zt">
      <PageHeader<'pages' | 'domains'>
        title={t('ztTitle')}
        tabs={{
          label: t('ztTitle'),
          selected: query.view ?? 'pages',
          change: (view) =>
            change({
              ztView: view === 'domains' ? view : undefined,
              ztSort: undefined,
              direction: undefined,
            }),
          items: [
            { id: 'pages', label: t('ztPages') },
            { id: 'domains', label: t('ztDomains') },
          ],
        }}
        context={
          !!data?.questions && (
            <>
              <OriginPicker
                data={data}
                change={(ztOrigin) =>
                  change({ ztOrigin, ztSource: undefined, ztSort: undefined, direction: undefined })
                }
              />
              <SpanPicker t={t} value={search.zeit} change={(zeit) => change({ zeit })} />
            </>
          )
        }
        actions={
          !!data?.total && (
            <Button icon="download" onClick={() => setExporting('head')}>
              {t('klExport')}
            </Button>
          )
        }
      />
      {result.isError ? (
        <LoadProblem query={result} />
      ) : !data ? (
        <Loading label={t('loading')} />
      ) : !measured ? (
        <Nothing data={data} />
      ) : (
        <>
          <Shares data={data} query={query} />
          <CitationTable
            key={query.view}
            data={data}
            query={query}
            change={change}
            exporting={exporting}
            setExporting={setExporting}
          />
        </>
      )}
    </div>
  )
}

function Shares({ data, query }: { data: VisibilityCitations; query: Listed }) {
  const { t, locale } = usePage()
  const read = query.kind === 'read'
  const groups = shownGroups(data)
  const [own, ...others] = groups.map((group) => ({
    label: t(`ztOwner_${group}`),
    points: coursePoints(data.points, group),
  }))
  const { comparison } = data
  const title = t(read ? 'ztHeadRead' : 'ztHead')
  // Without an answer there is no share, not one of 0 percent.
  if (!data.answers)
    return (
      <Panel className="oa-panel" title={title}>
        <CardEmpty shape="line" text={t('ztNoAnswers')} />
      </Panel>
    )
  return (
    <Panel className="oa-panel" title={title}>
      <div className="oa-head">
        <div className="oa-answer">
          {groups.map((group) => (
            <Figure
              key={group}
              value={percent(data.groups[group].answers, data.answers, locale)}
              label={t(read ? `ztReads_${group}` : `ztCites_${group}`)}
            >
              <Delta value={data.groups[group].change} title={t('ztPoints')} flat={group !== 'own'} />
            </Figure>
          ))}
          <p className="sub">
            {t('ztBase', { answers: data.answers, questions: data.answered })}
            {comparison.state === 'partial' && ' ' + t('ztNoCompare', { coverage: comparison.coverage })}
          </p>
        </div>
        {own && data.points.length > 1 ? (
          <div className="oa-course">
            <TimeChart
              title={t('ztCourse')}
              source="ai"
              height={190}
              series={own}
              others={others}
              display={(value) => percent(value, 100, locale)}
              tick={(key) => pointLabel(key, locale, data.zone, false)}
              date={(key) => pointLabel(key, locale, data.zone)}
            />
          </div>
        ) : (
          <CardEmpty shape="line" text={t(data.points.length ? 'ovaOneRun' : 'ovaNoCourse')} />
        )}
      </div>
    </Panel>
  )
}

// No answer is counted yet: the shape of the page and the one step that changes it.
function Nothing({ data }: { data: VisibilityCitations }) {
  const { t, locale, site, openSite } = usePage()
  const { running, waiting } = data
  const lock = useLocked(!site.canStart && !running && !waiting)
  const n = (value: number) => value.toLocaleString(locale)
  const backdrop = (
    <>
      <GhostGrid columns="1fr 2.4fr">
        <GhostKpis labels={[t('ztCites_own'), t('ztCites_rival'), t('ztCites_other')]} />
        <GhostChart label={t('ztCourse')} />
      </GhostGrid>
      <GhostTable
        label={t('ztPages')}
        columns={[t('ztPage'), t('ztOwner'), t('ztAnswers'), t('ztShare'), t('ztQuestions')]}
        rows={6}
      />
    </>
  )
  if (running)
    return (
      <EmptyState
        state="running"
        backdrop={backdrop}
        title={t('ztFirstRun')}
        note={t('ztLeave')}
        progress={{
          done: running.answers,
          total: running.expected,
          label: t('ztProgress', { answers: n(running.answers), expected: n(running.expected) }),
        }}
      />
    )
  if (waiting)
    return (
      <EmptyState
        state="empty"
        backdrop={backdrop}
        title={t('ztCounting')}
        note={t('ztCountingNote', { count: waiting })}
      />
    )
  return (
    <EmptyState
      state={site.canStart ? 'start' : 'locked'}
      backdrop={backdrop}
      title={t(data.questions ? 'ztEmptyPeriod' : 'ztEmpty')}
      note={site.canStart ? t('ztEmptyNote') : undefined}
      ask={lock.ask}
      action={
        site.canStart ? (
          <Button
            variant="primary"
            icon="target"
            onClick={() =>
              openSite(site, '/ki/tracking', data.questions ? { ansicht: 'automation' } : {})
            }
          >
            {t('ztSetUp')}
          </Button>
        ) : undefined
      }
    />
  )
}
