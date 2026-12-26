import { useState } from 'react'
import {
  Badge,
  Button,
  DataTable,
  Loading,
  Notice,
  Panel,
  Select,
  TimeChart,
  Values,
} from '@crawlfoundry/ui'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import type { Question } from '@crawlfoundry/contracts/visibility'
import {
  historyPageSize,
  type AnswerHistory,
  type AnswerHistoryQuery,
  type ResultCell,
} from '@crawlfoundry/contracts/visibility-export'
import { displayDate, usePage } from './context.ts'
import { Pages } from './documents.tsx'
import { ResultPanel } from './feature-state.tsx'
import { dailyMentions } from './visibility-data.ts'
import { ReadAnswer } from './visibility-editor.tsx'
import { useAnswerHistory } from './visibility-results-query.ts'

function Metrics({
  data: { newest, days },
  day,
  choose,
}: {
  data: AnswerHistory
  day: string
  choose: (day: string) => void
}) {
  const { t, locale } = usePage()
  const { answers: total } = newest
  const fraction = (n: number) => t('visRatio', { shown: n, total })
  const tick = (date: string) =>
    new Date(date).toLocaleDateString(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' })
  return (
    <>
      <Values
        items={[
          { label: t('visObservations'), value: total, icon: 'report' },
          { label: t('visMentions'), value: fraction(newest.mentioned), icon: 'eye', tone: 'neutral' },
          {
            label: t('visRate'),
            value: (newest.mentioned / total).toLocaleString(locale, {
              style: 'percent',
              maximumFractionDigits: 1,
            }),
            icon: 'chart',
            tone: 'neutral',
          },
          { label: t('visCitation'), value: fraction(newest.cited), icon: 'link' },
        ]}
      />
      {days.length > 1 && (
        <Panel title={t('visPerDay')} className="monitor-plot">
          <TimeChart
            title={t('visPerDay')}
            source="ai"
            series={{ label: t('visMentions'), points: dailyMentions(days) }}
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
                  ...days.map((row) => ({ value: row.day, label: tick(row.day) })).reverse(),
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
  domains: AnswerHistory['domains']
  choose: (domain: string) => void
}) {
  const { t } = usePage()
  const [more, setMore] = useState(false)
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

type Filter = NonNullable<AnswerHistoryQuery['result']> | 'all'
type Chosen = { day: string; domain: string; result: Filter; page: number }
function Answers({
  data,
  stale,
  questions,
  chosen,
  change,
}: {
  data: AnswerHistory
  stale: boolean
  questions: Question[]
  chosen: Chosen
  change: (patch: Partial<Chosen>) => void
}) {
  const { t, locale } = usePage()
  const [id, inspect] = useState<DocumentId>()
  const { total } = data
  // Rows of the filter before would open the wrong evidence.
  const rows = stale ? [] : data.rows
  const names = new Map(questions.map((q) => [q.id, q]))
  const answer = rows.find((row) => row.id === id)
  const question = answer && names.get(answer.prompt)
  // The server cuts the list into pages, so only a complete one can be sorted here.
  const sorted = (sort: (row: ResultCell) => string | number) =>
    total === rows.length ? { sort } : undefined
  return (
    <>
      <div className="toolbar">
        <Select<Filter>
          label={t('visFilterAnswers')}
          value={chosen.result}
          change={(result) => change({ result })}
          options={[
            { value: 'all', label: t('visAllAnswers') },
            { value: 'mentioned', label: t('visOnlyMentions') },
            { value: 'missing', label: t('visOnlyGaps') },
            { value: 'cited', label: t('visOnlyCitations') },
          ]}
        />
        {chosen.domain && (
          <Button variant="ghost" icon="close" onClick={() => change({ domain: '' })}>
            <bdi>{chosen.domain}</bdi>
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
                {names.size > 1 && <div className="vis-small sub">{names.get(r.prompt)?.body.text}</div>}
              </div>
            ),
            ...sorted((r) => r.model),
          },
          ...(names.size > 1
            ? [
                {
                  id: 'prompt',
                  title: t('visQuestion'),
                  display: (r: ResultCell) => names.get(r.prompt)?.body.text,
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
            ...sorted((r) => r.citations),
            display: (r) => r.citations,
          },
          {
            id: 'sources',
            title: t('visSources'),
            numeric: true,
            ...sorted((r) => r.sources),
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
        empty={
          stale ? <Loading label={t('loading')} /> : <Notice title={t('docEmptyFilter')} icon="filter" />
        }
      />
      <Pages
        page={chosen.page}
        change={(page) => change({ page })}
        limit={historyPageSize}
        total={total}
      />
      {answer && question && (
        <ReadAnswer id={answer.id} question={question} close={() => inspect(undefined)} />
      )}
    </>
  )
}

// Every stored answer to these questions, whether they are watched or not.
export function History({
  questions,
  model,
  select,
}: {
  questions: Question[]
  model: string
  select: (value: string) => void
}) {
  const { t } = usePage()
  const [chosen, set] = useState<Chosen>({ day: '', domain: '', result: 'all', page: 1 })
  const query = useAnswerHistory(questions, {
    page: chosen.page,
    ...(model && { model }),
    ...(chosen.day && { day: chosen.day }),
    ...(chosen.domain && { domain: chosen.domain }),
    ...(chosen.result !== 'all' && { result: chosen.result }),
  })
  // Another selection starts on its first page.
  const change = (patch: Partial<Chosen>) => set({ ...chosen, page: 1, ...patch })
  return (
    <ResultPanel query={query}>
      {(data) =>
        !data.models.length ? (
          <Panel>
            {data.waiting ? (
              <Notice
                title={t('ztCounting')}
                description={t('ztCountingNote', { count: data.waiting })}
                icon="bot"
              />
            ) : (
              <Notice title={t('visEmptyAnswers')} description={t('visMissing')} icon="bot" />
            )}
          </Panel>
        ) : (
          <>
            <div className="feature-row split">
              <h2>{t('visStored')}</h2>
              {(data.models.length > 1 || model) && (
                <Select
                  label={t('visModels')}
                  value={model}
                  change={(value) => {
                    change({ day: '', domain: '' })
                    select(value)
                  }}
                  options={[
                    { value: '', label: t('visAllModels') },
                    ...data.models.map((name) => ({ value: name, label: name })),
                  ]}
                />
              )}
            </div>
            {!!data.newest.answers && (
              <Metrics data={data} day={chosen.day} choose={(day) => change({ day, domain: '' })} />
            )}
            <Sources domains={data.domains} choose={(domain) => change({ domain })} />
            <Panel title={t('visHistory')} className="table-panel vis-table vis-history">
              <Answers
                data={data}
                stale={query.isPlaceholderData}
                questions={questions}
                chosen={chosen}
                change={change}
              />
            </Panel>
          </>
        )
      }
    </ResultPanel>
  )
}
