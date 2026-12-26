import { useState, type ReactNode } from 'react'
import {
  Button,
  DataTable,
  Field,
  Loading,
  Notice,
  Panel,
  Segments,
  Select,
  TimeChart,
} from '@crawlfoundry/ui'
import {
  mentions,
  type Observation,
  type Question,
  type Visibility,
} from '@crawlfoundry/contracts/visibility'
import { usePage, displayDate } from './context.ts'
import { ResultPanel, useSiteQuery } from './feature-state.tsx'
import {
  trackDayLimit,
  type AnswerChanges,
  type AnswerResults,
} from '@crawlfoundry/contracts/visibility-export'
import type { VisibilitySummary } from '@crawlfoundry/contracts/visibility-summary'
import { CitationQuestions } from './citations-detail.tsx'
import { Brands, Sources } from './overview-ai-answers.tsx'
import { sameModel, type Campaign } from './visibility-data.ts'
import { ReadAnswer, useAnswerReader } from './visibility-editor.tsx'
import { modelTrends } from './visibility-tracking-data.ts'
import { useAnswerChanges, useAnswerResults } from './visibility-results-query.ts'
import './overview-ai.css'
import './citations.css'
import './visibility-tracking-report.css'
import { VisibilitySchedule } from './visibility-schedule.tsx'
import { useAnswerSummary } from './visibility-summary-query.tsx'
import { LoadProblem } from './evidence.tsx'

type Shown = Pick<Observation, 'id' | 'prompt'>
type Open = (row: Shown) => void
type Cells = AnswerResults['cells']
const terms = (value: string) =>
  [
    ...new Set(
      value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ].slice(0, 10)
const percent = (n: number, total: number) => (total ? Math.round((n * 100) / total) + ' %' : '–')
function Bar({ hits, total }: { hits: number; total: number }) {
  return (
    <span className="vt-bar">
      <svg viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true">
        <rect width="100" height="6" rx="2" fill="var(--line)" />
        <rect width={total ? (100 * hits) / total : 0} height="6" rx="2" fill="currentColor" />
      </svg>
      {hits} / {total}
    </span>
  )
}

// Any other name, looked up in the newest answers. The browser reads their texts for it.
function Competition({ rows, open }: { rows: Cells; open: Open }) {
  const { t } = usePage()
  const [input, set] = useState('')
  const [confirmed, confirm] = useState(false)
  const names = terms(input)
  return (
    <div className="stack compact">
      <Field
        label={t('vtBrands')}
        value={input}
        change={(value) => {
          set(value)
          confirm(false)
        }}
        maxLength={400}
      />
      <Button disabled={!names.length || confirmed} onClick={() => confirm(true)}>
        {t('vtEvaluate', { count: rows.length })}
      </Button>
      {confirmed && <CompetitionResults rows={rows} names={names} open={open} />}
    </div>
  )
}

function CompetitionResults({ rows, names, open }: { rows: Cells; names: string[]; open: Open }) {
  const read = useAnswerReader()
  const query = useSiteQuery(['visibility-competition', rows.map((r) => r.id)], async (signal) => {
    const answers = []
    for (let i = 0; i < rows.length; i += 4) {
      signal.throwIfAborted()
      const batch = await Promise.all(
        rows.slice(i, i + 4).map(async (row) => {
          const record = await read(row.id, row.prompt, signal)
          return { row, text: record.body.response }
        }),
      )
      answers.push(...batch)
    }
    return answers
  })
  return (
    <ResultPanel query={query}>
      {(answers) =>
        names.map((name) => {
          const matches = answers.filter((a) => mentions(a.text, name))
          return (
            <div key={name} className="feature-row split">
              <bdi>{name}</bdi>
              <Bar hits={matches.length} total={answers.length} />
              {matches.map(({ row }) => (
                <Button key={row.id} variant="link" onClick={() => open(row)}>
                  {row.model}
                </Button>
              ))}
            </div>
          )
        })
      }
    </ResultPanel>
  )
}

type Metric = 'mentioned' | 'cited'
function ModelTrends({
  series,
  results: { models, previous },
  metric,
}: {
  results: AnswerResults
  series: ReturnType<typeof modelTrends>
  metric: Metric
}) {
  const { t, locale } = usePage()
  return (
    <div className="vt-trends">
      {series.map(
        (line, i) =>
          i % 6 === 0 && (
            <div className="vt-plot" key={line.label}>
              {line.points.length > 1 ? (
                <TimeChart
                  legend={false}
                  title={t(metric === 'mentioned' ? 'vtHistory' : 'vtCiteHistory')}
                  source="ai"
                  series={line}
                  others={series.slice(i + 1, i + 6)}
                  display={(n) => n.toLocaleString(locale) + ' %'}
                  tick={(date) =>
                    new Date(date).toLocaleDateString(locale, {
                      day: 'numeric',
                      month: 'short',
                      timeZone: 'UTC',
                    })
                  }
                  date={(date) => date + ' UTC'}
                  unavailable={t('visNoReading')}
                />
              ) : (
                <Notice title={t('vtCompare')} />
              )}
              <div className="vt-legend" data-viz="ai">
                <div className="vt-model sub">
                  <span>{t('vtModel')}</span>
                  <span>{t('vtHits')}</span>
                  <span>{t('vtShare')}</span>
                  <span title={previous ?? undefined}>{t('vtDelta')}</span>
                </div>
                {series.slice(i, i + 6).map(({ label }, index) => {
                  const model = models.find((row) => sameModel(label, row.model))
                  const total = model?.answers ?? 0
                  const hits = model?.[metric] ?? 0
                  const change = model?.change
                  const diff = change ? Math.round((100 * change[metric]) / change.pairs) : null
                  return (
                    <div key={label} className="vt-model">
                      <span>
                        <i aria-hidden="true" className={index ? 'other-' + index : 'current'} />
                        <bdi>{label}</bdi>
                      </span>
                      <span>{total ? hits + '/' + total : '–'}</span>
                      <strong>{percent(hits, total)}</strong>
                      <span
                        className={
                          diff === null || !diff ? 'sub' : diff > 0 ? 'vt-positive' : 'vt-negative'
                        }
                        title={
                          previous
                            ? previous + ' · ' + t('vtPairs') + ' ' + (change?.pairs ?? 0)
                            : undefined
                        }
                      >
                        {diff === null
                          ? '–'
                          : diff.toLocaleString(locale, { signDisplay: 'exceptZero' }) +
                            ' ' +
                            t('vtPoints')}
                      </span>
                    </div>
                  )
                })}
              </div>
            </div>
          ),
      )}
    </div>
  )
}

// The domains the answers link to. A domain opens the questions that lead there.
function LinkedDomains({
  data,
  total,
  campaign,
}: {
  data: VisibilitySummary
  total: NonNullable<VisibilitySummary['total']>
  campaign: Campaign | undefined
}) {
  const { search } = usePage()
  const [item, open] = useState<string>()
  return (
    <>
      <Sources
        total={total}
        scope={{ zeit: search.zeit, ztOrigin: data.origin ?? undefined }}
        open={open}
      />
      {item && (
        <CitationQuestions
          row={{ item }}
          query={{
            period: data.period,
            view: 'domains',
            ...(data.origin && { origin: data.origin }),
            ...(campaign && {
              campaign: {
                market: campaign.market,
                language: campaign.language,
                brand: campaign.brand,
              },
            }),
          }}
          sources={total.assistants.map((row) => ({ id: row.provider ?? row.model, ...row }))}
          zone={data.zone}
          close={() => open(undefined)}
        />
      )}
    </>
  )
}

// Counted on the server from every answer of the period.
function PeriodFigures({ campaign }: { campaign: Campaign | undefined }) {
  const { t, locale } = usePage()
  const summary = useAnswerSummary(campaign)
  if (summary.isError) return <LoadProblem query={summary} />
  const { data } = summary
  const total = data?.total
  const n = (value: number) => value.toLocaleString(locale)
  const part = (count: number) => t('vtOf', { count: n(count), total: n(total?.answers ?? 0) })
  const metrics: [string, string, ReactNode][] = [
    [
      t('vtBrand'),
      total ? percent(total.mentioned, total.answers) : '–',
      total && part(total.mentioned),
    ],
    [t('vtDomain'), total ? percent(total.cited, total.answers) : '–', total && part(total.cited)],
    [t('vtDomains'), total ? n(total.sourcesTotal) : '–', t('vtUnique')],
    [
      t('vtVolume'),
      total ? n(total.answers) : '–',
      data &&
        (data.waiting && !total ? t('ztCounting') : t('vtMeasurements', { count: data.measurements })),
    ],
  ]
  return (
    <div className="measure-grid vis-overview" aria-busy={!data}>
      {metrics.map(([label, value, note]) => (
        <div key={label} className="vis-metric">
          <span className="monitor-name">{label}</span>
          <div className="monitor-value">
            <strong className="figure">{value}</strong>
          </div>
          <small className="sub">{note}</small>
        </div>
      ))}
    </div>
  )
}

function Overview({
  tools,
  data,
  campaign,
  results,
  open,
}: {
  tools: ReactNode
  campaign: Campaign | undefined
  data: Visibility
  results: AnswerResults
  open: Open
}) {
  const { t } = usePage()
  const [metric, switchMetric] = useState<Metric>('mentioned')
  const [lens, set] = useState('models')
  const [input, edit] = useState('')
  const series = modelTrends(results, metric)
  const rows = results.cells
  const summary = useAnswerSummary(campaign)
  const period = summary.data
  // Answers count together, so other names are looked up in the chosen origin only. Without an answer
  // in the period the newest one decides.
  const origin = period && (period.origin ?? rows[0]?.origin)
  const same = rows.filter((row) => row.origin === origin)
  const topics = terms(input)
  return (
    <>
      <PeriodFigures campaign={campaign} />
      <Panel className="vt-analysis">
        <div className="feature-pad stack">
          <div className="feature-row split">
            <div className="vt-tabs">
              <Segments
                label={t('vtOverview')}
                value={lens}
                change={set}
                options={[
                  { value: 'models', label: t('vtModels') },
                  { value: 'brands', label: t('vtCompetition') },
                  { value: 'sources', label: t('visSourceTitle') },
                ]}
              />
            </div>
            {lens === 'models' && (
              <Segments
                label={t('vtResult')}
                value={metric}
                change={switchMetric}
                options={[
                  { value: 'mentioned', label: t('vtBrand') },
                  { value: 'cited', label: t('vtDomain') },
                ]}
              />
            )}
          </div>
          {lens === 'models' ? (
            <ModelTrends series={series} results={results} metric={metric} />
          ) : !period ? (
            // The figures above already show why.
            !summary.isError && <Loading label={t('loading')} />
          ) : lens === 'brands' ? (
            <div className="stack">
              {period.total && <Brands data={period} />}
              <Competition key={same.map((r) => r.id).join()} rows={same} open={open} />
            </div>
          ) : period.total ? (
            <LinkedDomains data={period} total={period.total} campaign={campaign} />
          ) : (
            <Notice title={t('vtAbsent')} />
          )}
        </div>
        <div className="vt-footer feature-row split">{tools}</div>
      </Panel>
      <Panel className="vt-topics">
        <div className="feature-pad stack">
          <div className="feature-row split">
            <strong>{t('vtTopics')}</strong>
            <Field label={t('vtTerms')} value={input} change={edit} maxLength={400} />
          </div>
          <div className="vt-scroll">
            <DataTable<string>
              caption={t('vtTopics')}
              rows={topics.length ? topics : [t('vtAll')]}
              identify={(topic) => topic}
              empty={null}
              columns={[
                { id: 'topic', title: '', mobile: true, display: (topic) => topic },
                ...series.map(({ label: name }, i) => ({
                  id: 'm' + i,
                  title: name,
                  mobile: true,
                  header: (
                    <span className="vt-heading">
                      <i aria-hidden="true" className={i % 6 ? 'other-' + (i % 6) : 'current'} />
                      {name}
                    </span>
                  ),
                  display: (topic: string) => {
                    const ids = new Set(
                      data.questions
                        .filter(
                          (q) =>
                            !topics.length || q.body.text.toLowerCase().includes(topic.toLowerCase()),
                        )
                        .map((q) => q.id),
                    )
                    const cells = rows.filter((o) => ids.has(o.prompt) && sameModel(o.model, name))
                    const first = cells.find((o) => !o.mentioned) ?? cells[0]
                    const n = cells.filter((o) => o.mentioned).length
                    return first ? (
                      <Button
                        className="vt-cell"
                        data-level={Math.ceil((n * 4) / cells.length)}
                        onClick={() => open(first)}
                      >
                        {n} / {cells.length}
                      </Button>
                    ) : (
                      '–'
                    )
                  },
                })),
              ]}
            />{' '}
          </div>
        </div>
      </Panel>
    </>
  )
}

function Cell({ row, open }: { row: Cells[number] | undefined; open: Open }) {
  const { t, locale } = usePage()
  if (!row) return <span title={t('visNoReading')}>!</span>
  const label = [
    row.model,
    displayDate(row.observedAt, locale),
    t(row.mentioned ? 'visYes' : 'visNo'),
    row.mentioned && row.mentionRank,
    t(row.cited ? 'visCited' : 'visNotCited'),
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <Button
      title={label}
      aria-label={label}
      className="vt-cell"
      data-hit={row.mentioned || row.cited}
      onClick={() => open(row)}
    >
      {row.mentioned ? (row.mentionRank ? '#' + row.mentionRank : '✓') : row.cited ? '' : '–'}
      {row.cited ? ' ↗' : ''}
    </Button>
  )
}

function Matrix({
  tools,
  data,
  results,
  open,
}: {
  data: Visibility
  results: AnswerResults
  open: Open
  tools: ReactNode
}) {
  const { t, openSite, site } = usePage()
  const [status, set] = useState('all')
  const { models, day } = results
  const rows = new Map<string, Cells>()
  for (const row of results.cells) rows.set(row.prompt, [...(rows.get(row.prompt) ?? []), row])
  const days = results.days
    .filter((d) => !day || d <= day)
    .slice(0, trackDayLimit)
    .reverse()
  const history = days.length >= 3
  const tracks = new Map(results.tracks.map((track) => [track.prompt, track.points]))
  const questions = data.questions.filter((q) => {
    const cells = rows.get(q.id) ?? []
    return (
      status === 'all' ||
      (status === 'missing'
        ? cells.length < models.length || !cells.length
        : cells.some((o) =>
            status === 'yes' ? o.mentioned : status === 'cite' ? o.cited : !o.mentioned && !o.cited,
          ))
    )
  })
  return (
    <Panel>
      <div className="feature-pad stack">
        <div className="feature-row">
          {tools}
          <Select
            label={t('vtResult')}
            value={status}
            change={set}
            options={[
              { value: 'all', label: t('vtAll') },
              { value: 'yes', label: t('visYes') },
              { value: 'cite', label: t('visCited') },
              { value: 'none', label: t('vtNone') },
              { value: 'missing', label: t('visNoReading') },
            ]}
          />
        </div>
        <span className="sub">
          {t('vtKey')} {history && t('vtDates')}
        </span>
        <div className="vt-scroll">
          <DataTable<Question>
            caption={t('vtQuestions')}
            rows={questions}
            identify={(q) => q.id}
            empty={<Notice title={t('docEmptyFilter')} />}
            columns={[
              {
                id: 'question',
                title: questions.length + ' ' + t('vtQuestions'),
                mobile: true,
                display: (q) => (
                  <Button
                    variant="link"
                    onClick={() => openSite(site, '/ki/prompts', { entry: q.id, origin: 'tracking' })}
                  >
                    {q.body.text}
                  </Button>
                ),
              },
              ...(history
                ? [
                    {
                      id: 'days',
                      title: t('vtHistory'),
                      display: (q: Question) => (
                        <div className="vt-track">
                          {days.map((d) => {
                            const point = tracks.get(q.id)?.find((row) => row.day === d)
                            const label =
                              d +
                              ' · ' +
                              (point
                                ? t('visMentions') + ' ' + point.mentioned + ' / ' + point.answers
                                : t('visNoReading'))
                            return (
                              <Button
                                key={d}
                                title={label}
                                aria-label={label}
                                disabled={!point}
                                onClick={() => point && open({ id: point.answer, prompt: q.id })}
                              >
                                <svg width="10" height="26" aria-hidden="true">
                                  <rect
                                    width="10"
                                    height={
                                      point ? Math.max(2, (26 * point.mentioned) / point.answers) : 0
                                    }
                                    fill="currentColor"
                                    transform="translate(0 26) scale(1 -1)"
                                  />
                                </svg>
                              </Button>
                            )
                          })}
                        </div>
                      ),
                    },
                  ]
                : []),
              ...models.map((m, i) => ({
                id: 'm' + i,
                title: m.model,
                mobile: true,
                display: (q: Question) => (
                  <Cell row={rows.get(q.id)?.find((o) => sameModel(o.model, m.model))} open={open} />
                ),
              })),
            ]}
          />
        </div>
      </div>
    </Panel>
  )
}

function Changes({
  data,
  day,
  open,
  tools,
}: {
  tools: (days: string[], day: string) => ReactNode
  data: Visibility
  day: string
  open: Open
}) {
  const [base, set] = useState('')
  const query = useAnswerChanges(data.questions, day, base)
  return (
    <ResultPanel query={query}>
      {(changes) => (
        <ChangeList
          changes={changes}
          tools={tools(changes.days, changes.day ?? '')}
          choose={set}
          open={open}
        />
      )}
    </ResultPanel>
  )
}

function ChangeList({
  changes,
  tools,
  choose,
  open,
}: {
  changes: AnswerChanges
  tools: ReactNode
  choose: (day: string) => void
  open: Open
}) {
  const { t } = usePage()
  const { day, base } = changes
  if (!day || !base)
    return (
      <Panel>
        <div className="feature-pad feature-row">
          {tools}
          <span className="sub">{t('vtCompare')}</span>
        </div>
      </Panel>
    )
  return (
    <Panel>
      <div className="feature-pad stack">
        <div className="feature-row">
          {tools}
          <Select
            label={t('vtBase')}
            value={base}
            change={choose}
            options={changes.days.filter((d) => d < day).map((d) => ({ label: d, value: d }))}
          />
        </div>
        <span className="sub">
          {t('vtCompare')} {t('vtPairs')} · {changes.pairs}
        </span>
        {(['mentioned', 'cited', 'rank'] as const).map((key) => {
          const { lost, won } = changes[key]
          return (
            <div key={key} className="vt-line">
              <b>
                {t(key === 'mentioned' ? 'visMentions' : key === 'cited' ? 'visCitations' : 'visPlace')}
              </b>
              <span className="vt-negative">
                {t('vtLosses')} <Bar hits={lost} total={changes.pairs} />
              </span>
              <span className="vt-positive">
                {t('vtWins')} <Bar hits={won} total={changes.pairs} />
              </span>
            </div>
          )
        })}
        {changes.rows.map(({ question, now, before }) => (
          <div key={now.id} className="feature-row split">
            <bdi>
              {question} · {now.model}
            </bdi>
            <span>
              <Cell row={before} open={open} /> → <Cell row={now} open={open} />
            </span>
          </div>
        ))}
      </div>
    </Panel>
  )
}

export function Tracking({
  data,
  campaign,
  children,
  view,
  change,
  controls,
  search,
}: {
  data: Visibility
  campaign?: Campaign | undefined
  children: ReactNode
  view: string
  change: (next: string) => void
  controls?: ReactNode
  search?: ReactNode
}) {
  const { t } = usePage()
  const [selected, set] = useState('')
  const [pick, open] = useState<Shown>()
  const query = useAnswerResults(data.questions, selected)
  const question = data.questions.find((q) => q.id === pick?.prompt)
  const show = (value: string, next: string) => {
    set(value)
    change(next)
  }
  const tools = (days: string[], day: string) => (
    <>
      {controls}
      {!!days.length && (
        <Select
          label={t('vtDay')}
          value={day}
          change={set}
          options={[
            ...(view === 'changes' ? [] : [{ value: '', label: t('vtLatest') }]),
            ...days.map((d) => ({ value: d, label: d })),
          ]}
        />
      )}
    </>
  )
  return (
    <div className="vt-report stack">
      {!data.questions.length && !search ? (
        children
      ) : (
        <>
          {view === 'overview' && (
            <ResultPanel query={query}>
              {(results) =>
                results.cells.length ? (
                  <Overview
                    tools={tools(results.days, results.day ?? '')}
                    results={results}
                    data={data}
                    campaign={campaign}
                    open={open}
                  />
                ) : (
                  <>
                    {controls}
                    <Notice
                      title={t('visEmptyAnswers')}
                      description={t('visMissing')}
                      action={<Button onClick={() => change('matrix')}>{t('vtSetup')}</Button>}
                    />
                  </>
                )
              }
            </ResultPanel>
          )}
          {view === 'matrix' && (
            <ResultPanel query={query}>
              {(results) => (
                <Matrix
                  tools={
                    <>
                      {search}
                      {tools(results.days, results.day ?? '')}
                    </>
                  }
                  results={results}
                  data={data}
                  open={open}
                />
              )}
            </ResultPanel>
          )}
          {view === 'changes' && <Changes tools={tools} data={data} day={selected} open={open} />}
          {view === 'runs' && (
            <>
              <VisibilitySchedule
                setup={() => show('', 'matrix')}
                answers={(day) => show(query.data?.days.includes(day) ? day : '', 'matrix')}
              />
              {!!data.observations.length && (
                <>
                  {controls}
                  {children}
                </>
              )}
            </>
          )}
        </>
      )}
      {pick && question && <ReadAnswer question={question} id={pick.id} close={() => open(undefined)} />}
    </div>
  )
}
