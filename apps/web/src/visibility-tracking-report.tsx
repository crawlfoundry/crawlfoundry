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
  latestAnswers,
  byAssistant,
  sameModel,
  sourceDomains,
  type Campaign,
} from './visibility-data.ts'
import { ReadAnswer, useAnswerReader } from './visibility-editor.tsx'
import { modelTrends, measurements, differences } from './visibility-tracking-data.ts'
import './visibility-tracking-report.css'
import { VisibilitySchedule } from './visibility-schedule.tsx'
import { useAnswerSummary } from './visibility-summary-query.tsx'
import { LoadProblem } from './evidence.tsx'

type Open = (row: Observation) => void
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

function Competition({ rows, open }: { rows: Observation[]; open: Open }) {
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

function CompetitionResults({
  rows,
  names,
  open,
}: {
  rows: Observation[]
  names: string[]
  open: Open
}) {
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
  data,
  day,
  metric,
  rows,
}: {
  data: Visibility
  day: string
  series: ReturnType<typeof modelTrends>
  metric: Metric
  rows: Observation[]
}) {
  const { t, locale } = usePage()

  const days = measurements(data.observations)
  const previous = days.find((d) => d.day < (day || days[0]?.day || ''))
  const pairs = differences(rows, previous?.latest ?? [])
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
                  <span title={previous?.day}>{t('vtDelta')}</span>
                </div>
                {series.slice(i, i + 6).map(({ label }, index) => {
                  const cells = rows.filter((o) => sameModel(label, o.model))
                  const hits = cells.filter((o) => o[metric]).length
                  const comparable = pairs.filter((p) => sameModel(label, p.row.model))
                  const diff = comparable.length
                    ? Math.round(
                        (comparable.reduce(
                          (sum, p) => sum + Number(p.row[metric]) - Number(p.old[metric]),
                          0,
                        ) *
                          100) /
                          comparable.length,
                      )
                    : null
                  return (
                    <div key={label} className="vt-model">
                      <span>
                        <i aria-hidden="true" className={index ? 'other-' + index : 'current'} />
                        <bdi>{label}</bdi>
                      </span>
                      <span>{cells.length ? hits + '/' + cells.length : '–'}</span>
                      <strong>{percent(hits, cells.length)}</strong>
                      <span
                        className={
                          diff === null || !diff ? 'sub' : diff > 0 ? 'vt-positive' : 'vt-negative'
                        }
                        title={
                          previous
                            ? previous.day + ' · ' + t('vtPairs') + ' ' + comparable.length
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

// Counted on the server from every answer of the period. The lists below show the latest answers only.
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
  rows,
  open,
  day,
}: {
  tools: ReactNode
  campaign: Campaign | undefined
  day: string
  data: Visibility
  rows: Observation[]
  open: Open
}) {
  const { t } = usePage()
  const [metric, switchMetric] = useState<Metric>('mentioned')
  const [lens, set] = useState('models')
  const [input, edit] = useState('')
  const series = modelTrends(data.observations, day, metric)
  // The lists count answers together, so they hold the chosen origin only. Without an answer in the
  // period the newest one decides.
  const summary = useAnswerSummary(campaign)
  const origin = summary.data && (summary.data.origin ?? rows[0]?.origin)
  const same = rows.filter((row) => row.origin === origin)
  const domains = sourceDomains(same)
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
          {lens !== 'models' && !summary.data ? (
            // The figures above already show why.
            !summary.isError && <Loading label={t('loading')} />
          ) : lens === 'brands' ? (
            <Competition key={same.map((r) => r.id).join()} rows={same} open={open} />
          ) : lens === 'models' ? (
            <ModelTrends series={series} data={data} day={day} metric={metric} rows={rows} />
          ) : domains?.length ? (
            domains.map((d) => (
              <details key={d.domain}>
                <summary>
                  {d.domain} · {t('visCitations')} {d.citations} · {t('visSources')} {d.sources}
                </summary>
                {d.answers.map((o) => (
                  <Button key={o.id} variant="link" onClick={() => open(o)}>
                    {o.model} · {data.questions.find((q) => q.id === o.prompt)?.body.text}
                  </Button>
                ))}
              </details>
            ))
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

function Cell({ row, open }: { row: Observation | undefined; open: Open }) {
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
  rows,
  open,
  day,
}: {
  data: Visibility
  rows: Observation[]
  open: Open
  day: string
  tools: ReactNode
}) {
  const { t, openSite, site } = usePage()
  const [status, set] = useState('all')
  const models = byAssistant(rows)
  const days = measurements(data.observations)
    .filter((d) => !day || d.day <= day)
    .reverse()
  const history = days.length >= 3
  const questions = data.questions.filter((q) => {
    const cells = rows.filter((o) => o.prompt === q.id)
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
                            const cells = d.latest.filter((o) => o.prompt === q.id)
                            const hits = cells.filter((o) => o.mentioned)
                            const first = hits[0] ?? cells[0]
                            const label =
                              d.day +
                              ' · ' +
                              (first
                                ? t('visMentions') + ' ' + hits.length + ' / ' + cells.length
                                : t('visNoReading'))
                            return (
                              <Button
                                key={d.day}
                                title={label}
                                aria-label={label}
                                disabled={!first}
                                onClick={() => first && open(first)}
                              >
                                <svg width="10" height="26" aria-hidden="true">
                                  <rect
                                    width="10"
                                    height={first ? Math.max(2, (26 * hits.length) / cells.length) : 0}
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
                title: m.name,
                mobile: true,
                display: (q: Question) => (
                  <Cell
                    row={rows.find((o) => o.prompt === q.id && sameModel(o.model, m.name))}
                    open={open}
                  />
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
  tools: ReactNode
  data: Visibility
  day: string
  open: Open
}) {
  const { t } = usePage()
  const [selected, set] = useState('')
  const days = measurements(data.observations)
  const current = days.find((d) => d.day === day) ?? days[0]
  const earlier = days.filter((d) => current && d.day < current.day)
  const base = earlier.find((d) => d.day === selected) ?? earlier[0]
  if (!current || !base)
    return (
      <Panel>
        <div className="feature-pad feature-row">
          {tools}
          <span className="sub">{t('vtCompare')}</span>
        </div>
      </Panel>
    )
  const pairs = differences(current.latest, base.latest)
  return (
    <Panel>
      <div className="feature-pad stack">
        <div className="feature-row">
          {tools}
          <Select
            label={t('vtBase')}
            value={base.day}
            change={set}
            options={earlier.map((d) => ({ label: d.day, value: d.day }))}
          />
        </div>
        <span className="sub">
          {t('vtCompare')} {t('vtPairs')} · {pairs.length}
        </span>
        {(['mention', 'citation', 'rank'] as const).map((key) => {
          const losses = pairs.filter((p) => p[key] < 0).length
          const wins = pairs.filter((p) => p[key] > 0).length
          return (
            <div key={key} className="vt-line">
              <b>
                {t(key === 'mention' ? 'visMentions' : key === 'citation' ? 'visCitations' : 'visPlace')}
              </b>
              <span className="vt-negative">
                {t('vtLosses')} <Bar hits={losses} total={pairs.length} />
              </span>
              <span className="vt-positive">
                {t('vtWins')} <Bar hits={wins} total={pairs.length} />
              </span>
            </div>
          )
        })}
        {pairs
          .filter((p) => p.mention || p.citation || p.rank)
          .map(({ old, row }) => (
            <div key={row.id} className="feature-row split">
              <bdi>
                {data.questions.find((q) => q.id === row.prompt)?.body.text} · {row.model}
              </bdi>
              <span>
                <Cell row={old} open={open} /> → <Cell row={row} open={open} />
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
  const [pick, open] = useState<Observation>()
  const days = measurements(data.observations)
  const day = days.find((d) => d.day === selected)
  const rows = day?.latest ?? latestAnswers(data.observations)
  const question = data.questions.find((q) => q.id === pick?.prompt)
  const show = (value: string, next: string) => {
    set(value)
    change(next)
  }
  const tools = (
    <>
      {controls}
      {!!days.length && view !== 'runs' && (
        <Select
          label={t('vtDay')}
          value={day?.day ?? (view === 'changes' ? (days[0]?.day ?? '') : '')}
          change={set}
          options={[
            ...(view === 'changes' ? [] : [{ value: '', label: t('vtLatest') }]),
            ...days.map((d) => ({ value: d.day, label: d.day })),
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
          {view === 'overview' &&
            (rows.length ? (
              <Overview
                tools={tools}
                rows={rows}
                data={data}
                campaign={campaign}
                open={open}
                day={day?.day ?? ''}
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
            ))}
          {view === 'matrix' && (
            <Matrix
              tools={
                <>
                  {search}
                  {tools}
                </>
              }
              rows={rows}
              data={data}
              open={open}
              day={day?.day ?? ''}
            />
          )}
          {view === 'changes' && <Changes tools={tools} data={data} day={day?.day ?? ''} open={open} />}
          {view === 'runs' && (
            <>
              <VisibilitySchedule
                setup={() => show('', 'matrix')}
                answers={(day) => show(days.some((d) => d.day === day) ? day : '', 'matrix')}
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
      {pick && question && (
        <ReadAnswer
          question={question}
          id={pick.id}
          localRun={pick.localRun}
          close={() => open(undefined)}
        />
      )}
    </div>
  )
}
