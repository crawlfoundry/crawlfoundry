import { useState } from 'react'
import { Badge, Button, DataTable, Notice, Panel, Select, TimeChart, Values } from '@crawlfoundry/ui'
import {
  observationLimit,
  type Observation,
  type Visibility,
  type VisibilityQuery,
} from '@crawlfoundry/contracts/visibility'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import { displayDate, usePage } from './context.ts'
import { Pages } from './documents.tsx'
import { ResultPanel } from './feature-state.tsx'
import {
  byAssistant,
  dailyMentions,
  latestAnswers,
  sameModel,
  sourceDomains,
  summary,
} from './visibility-data.ts'
import { ReadAnswer } from './visibility-editor.tsx'
import { useVisibility } from './visibility-query.ts'

function Metrics({
  entries,
  day,
  choose,
}: {
  entries: Observation[]
  day: string
  choose: (day: string) => void
}) {
  const { t, locale } = usePage()
  const stats = summary(entries)
  const fraction = (n: number) => t('visRatio', { shown: n, total: stats.total })
  const points = dailyMentions(entries)
  const tick = (date: string) =>
    new Date(date).toLocaleDateString(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' })
  return (
    <>
      <Values
        items={[
          { label: t('visObservations'), value: stats.total, icon: 'report' },
          { label: t('visMentions'), value: fraction(stats.mentions), icon: 'eye', tone: 'neutral' },
          {
            label: t('visRate'),
            value: (stats.mentions / stats.total).toLocaleString(locale, {
              style: 'percent',
              maximumFractionDigits: 1,
            }),
            icon: 'chart',
            tone: 'neutral',
          },
          { label: t('visCitation'), value: fraction(stats.cited), icon: 'link' },
        ]}
      />
      {points.filter((point) => point.value !== null).length > 1 && (
        <Panel title={t('visPerDay')} className="monitor-plot">
          <TimeChart
            title={t('visPerDay')}
            source="ai"
            series={{ label: t('visMentions'), points }}
            display={(n) => n.toLocaleString(locale)}
            tick={tick}
            date={(date) =>
              new Date(date).toLocaleDateString(locale, { dateStyle: 'medium', timeZone: 'UTC' })
            }
            unavailable={t('visNoReading')}
          />
          <div className="vis-foot stack compact">
            <span className="sub">{t('visDayHelp')}</span>
            <div className="feature-row">
              <span>{t('visEvidenceDay')}</span>
              <Select
                label={t('visEvidenceDay')}
                value={day}
                change={choose}
                options={[
                  { value: '', label: t('visAllDays') },
                  ...points
                    .filter((p) => p.value !== null)
                    .reverse()
                    .map((p) => ({ value: p.date, label: tick(p.date) })),
                ]}
              />
            </div>
          </div>
        </Panel>
      )}
    </>
  )
}

function Sources({
  domains,
  choose,
}: {
  domains: ReturnType<typeof sourceDomains>
  choose: (domain: string) => void
}) {
  const { t } = usePage()
  const [more, setMore] = useState(false)
  if (!domains) return <Notice title={t('visPartialLinks')} icon="link" />
  if (!domains.length) return null
  return (
    <Panel className="table-panel vis-table vis-domains" title={t('visByDomain')}>
      <DataTable
        caption={t('visByDomain')}
        rows={more ? domains : domains.slice(0, 5)}
        identify={(r) => r.domain}
        columns={[
          {
            id: 'domain',
            title: t('visDomain'),
            mobile: true,
            display: (r) => (
              <Button variant="link" onClick={() => choose(r.domain)}>
                <bdi>{r.domain}</bdi>
              </Button>
            ),
          },
          {
            id: 'citations',
            title: t('visCitations'),
            numeric: true,
            mobile: true,
            display: (r) => r.citations,
          },
          {
            id: 'other',
            title: t('visSources'),
            numeric: true,
            mobile: true,
            display: (r) => r.sources,
          },
        ]}
        empty={null}
      />
      <div className="vis-foot feature-row split">
        <span className="sub">{t('visSourceHelp')}</span>
        {!more && domains.length > 5 && (
          <Button variant="ghost" onClick={() => setMore(true)}>
            {t('visMore')}
          </Button>
        )}
      </div>
    </Panel>
  )
}

type AnswerFilter = 'all' | 'mention' | 'miss' | 'cited'
function Answers({
  data,
  entries,
  source,
}: {
  data: Visibility
  entries: Observation[]
  source?: { domain: string; clear: () => void }
}) {
  const { t, locale } = usePage()
  const [id, inspect] = useState<DocumentId>()
  const [filter, setFilter] = useState<AnswerFilter>('all')
  const rows = entries.filter(
    (row) =>
      filter === 'all' ||
      (filter === 'mention' ? row.mentioned : filter === 'miss' ? !row.mentioned : row.cited),
  )
  const questions = new Map(data.questions.map((q) => [q.id, q]))
  const answer = rows.find((row) => row.id === id)
  const question = answer && questions.get(answer.prompt)
  return (
    <>
      <div className="toolbar">
        <Select
          label={t('visFilterAnswers')}
          value={filter}
          change={setFilter}
          options={[
            { value: 'all', label: t('visAllAnswers') },
            { value: 'mention', label: t('visOnlyMentions') },
            { value: 'miss', label: t('visOnlyGaps') },
            { value: 'cited', label: t('visOnlyCitations') },
          ]}
        />
        {source && (
          <Button variant="ghost" icon="close" onClick={source.clear}>
            <bdi>{source.domain}</bdi>
          </Button>
        )}
      </div>
      <DataTable
        caption={t('visHistory')}
        rows={rows}
        identify={(r) => r.id}
        columns={[
          {
            id: 'model',
            title: t('visModelShort'),
            mobile: true,
            display: (r) => (
              <div>
                <Button variant="link" onClick={() => inspect(r.id)}>
                  {r.model}
                </Button>
                <div className="sub">{displayDate(r.observedAt, locale)}</div>
                {r.localRun && (
                  <span className="sub">
                    {t(r.localRun === 'once' ? 'visRunOnce' : 'visRunPlanned')}
                  </span>
                )}
                {questions.size > 1 && (
                  <div className="vis-small sub">{questions.get(r.prompt)?.body.text}</div>
                )}
              </div>
            ),
            sort: (r) => r.model,
          },
          ...(questions.size > 1
            ? [
                {
                  id: 'prompt',
                  title: t('visQuestion'),
                  display: (r: Observation) => questions.get(r.prompt)?.body.text,
                },
              ]
            : []),
          {
            id: 'mention',
            title: t('visMention'),
            mobile: true,
            display: (r) => (
              <div className="stack compact">
                <Badge tone={r.mentioned ? 'teal' : 'neutral'}>
                  {t(r.mentioned ? 'visYes' : 'visNo')}
                </Badge>
                {r.mentioned && r.mentionRank && (
                  <span className="sub">
                    {t('visPlace')} {r.mentionRank}
                  </span>
                )}
              </div>
            ),
          },
          {
            id: 'cited',
            title: t('visCitation'),
            mobile: true,
            display: (r) => (
              <Badge tone={r.cited ? 'teal' : 'neutral'}>
                {t(r.cited ? 'visCited' : 'visNotCited')}
              </Badge>
            ),
          },
          {
            id: 'citations',
            title: t('visCitations'),
            numeric: true,
            sort: (r) => r.citations,
            display: (r) => r.citations,
          },
          {
            id: 'sources',
            title: t('visSources'),
            numeric: true,
            sort: (r) => r.sources,
            display: (r) => r.sources,
          },
          {
            id: 'read',
            title: t('docOptions'),
            display: (r) => (
              <Button variant="ghost" icon="next" onClick={() => inspect(r.id)}>
                {t('docRead')}
              </Button>
            ),
          },
        ]}
        empty={<Notice title={t('docEmptyFilter')} icon="filter" />}
      />
      {answer && question && (
        <ReadAnswer
          id={answer.id}
          localRun={answer.localRun}
          question={question}
          close={() => inspect(undefined)}
        />
      )}
    </>
  )
}

function HistoryPage({
  data,
  query,
  model,
}: {
  data: Visibility
  query: VisibilityQuery
  model: string
}) {
  const { t } = usePage()
  const [page, go] = useState(1)
  const [domain, setDomain] = useState('')
  const [day, choose] = useState('')
  const partial = data.observationsTotal > observationLimit
  const fetch = page > 1 || Boolean(model && partial)
  const more = useVisibility({ ...query, historyPage: page, ...(model ? { model } : {}) }, fetch)
  const ids = new Set(data.questions.map((q) => q.id))
  const selected = (entries: Observation[]) =>
    entries.filter((o) => ids.has(o.prompt) && (!model || sameModel(o.model, model)))
  const recent = selected(data.observations)
  const measured = day
    ? latestAnswers(recent.filter((o) => new Date(o.observedAt).toISOString().slice(0, 10) === day))
    : recent
  const domains = sourceDomains(measured)
  const links = domains?.find((row) => row.domain === domain)?.answers
  return (
    <>
      {!!recent.length && (
        <Metrics
          entries={recent}
          day={day}
          choose={(value) => {
            choose(value)
            setDomain('')
            go(1)
          }}
        />
      )}
      <Sources domains={domains} choose={setDomain} />
      <Panel title={t('visHistory')} className="table-panel vis-table vis-history">
        {links ? (
          <Answers
            key="selection"
            data={data}
            entries={links}
            source={{ domain, clear: () => setDomain('') }}
          />
        ) : day ? (
          <Answers key={day} data={data} entries={measured} />
        ) : fetch ? (
          <ResultPanel query={more}>
            {(value) => (
              <>
                <Answers data={data} entries={selected(value.observations)} />
                <Pages
                  page={page}
                  change={go}
                  limit={observationLimit}
                  total={value.observationsTotal}
                />
              </>
            )}
          </ResultPanel>
        ) : (
          <>
            <Answers data={data} entries={recent} />
            <Pages page={page} change={go} limit={observationLimit} total={data.observationsTotal} />
          </>
        )}
      </Panel>
    </>
  )
}

export function History({
  data,
  query,
  model,
  select,
}: {
  data: Visibility
  query: VisibilityQuery
  model: string
  select: (value: string) => void
}) {
  const { t } = usePage()
  const models = byAssistant(data.observations)
  if (!data.observationsTotal)
    return (
      <Panel>
        <Notice title={t('visEmptyAnswers')} description={t('visMissing')} icon="bot" />
      </Panel>
    )
  return (
    <>
      <div className="feature-row split">
        <h2>{t('visStored')}</h2>
        {(models.length > 1 || model) && (
          <Select
            label={t('visModels')}
            value={model}
            change={select}
            options={[
              { value: '', label: t('visAllModels') },
              ...models.map((row) => ({ value: row.name, label: row.name })),
            ]}
          />
        )}
      </div>
      <HistoryPage key={model} data={data} query={query} model={model} />
      <div className="sub">{t('visBase')}</div>
    </>
  )
}
