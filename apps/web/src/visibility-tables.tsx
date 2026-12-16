import { useState, type ReactNode } from 'react'
import { Badge, Button, DataTable, Icon, Notice, Panel, Trend } from '@crawlfoundry/ui'
import type { Visibility, Question } from '@crawlfoundry/contracts/visibility'
import { displayDate, usePage } from './context.ts'
import { byAssistant, dailyMentions, promptCounts, promptResults } from './visibility-data.ts'

type PromptRow = Omit<ReturnType<typeof promptResults>, 'question' | 'id'> & {
  id: string
  question?: Question
}
type ModelRow = { name: string; mentions: number; total: number; week: number | null; latest?: number }

// Only the five prompts actually shown in the design. These are display rows,
// never documents, answers, or input for a save operation.
const examplePrompts: PromptRow[] = (
  [
    ['fahrradladen bad tölz', 3, 1, 4],
    ['bestes e-bike für pendler', 2, 2, 3],
    ['e-bike akku reparatur kosten', 2, 3, 2],
    ['gravelbike für einsteiger', 1, 4, 1],
    ['e-bike leasing anbieter', 0, null, 0],
  ] as const
).map(([text, mentions, rank, sources]) => ({ id: text, text, mentions, rank, sources, total: 3 }))
const exampleModels: ModelRow[] = [
  { name: 'ChatGPT', mentions: 5, total: 24, week: 1 },
  { name: 'Gemini', mentions: 3, total: 24, week: 0 },
  { name: 'Perplexity', mentions: 1, total: 24, week: -1 },
]

function Delta({ value }: { value: number | null }) {
  const { locale } = usePage()
  if (value === null) return <>–</>
  if (!value) return <span className="sub">±0</span>
  return (
    <span className={'monitor-delta ' + (value > 0 ? 'up' : 'down')}>
      {value.toLocaleString(locale, { signDisplay: 'always' })}
    </span>
  )
}
function useDetailRow() {
  const { t } = usePage()
  const [expanded, setExpanded] = useState('')
  return {
    expanded,
    toggle: (id: string, label: string) => (
      <Button
        className="vis-expand"
        variant="ghost"
        icon="expand"
        aria-label={t('more') + ' · ' + label}
        aria-expanded={expanded === id}
        onClick={() => setExpanded(expanded === id ? '' : id)}
      />
    ),
  }
}
function Foot({
  shown,
  total,
  expand,
}: {
  shown: number
  total: number
  expand?: (() => void) | undefined
}) {
  const { t } = usePage()
  return (
    <div className="feature-row split vis-foot">
      <span className="sub" aria-live="polite">
        {t('visShown', { shown, total })}
      </span>
      {expand && (
        <Button variant="ghost" onClick={expand}>
          {t('visMore')}
        </Button>
      )}
    </div>
  )
}
export function TableTools({
  count,
  sample,
  children,
}: {
  count: number
  sample?: boolean
  children?: ReactNode
}) {
  const { t } = usePage()
  return (
    <div className="toolbar">
      <span className="vis-count">{t('visAll', { count })}</span>
      {sample ? (
        <span className="feature-row sub">
          <span>{t('visPreview')}</span>
          <Badge icon="eye" tone="blue">
            {t('msExampleSite')}
          </Badge>
        </span>
      ) : (
        children
      )}
    </div>
  )
}
export function PromptTable({
  data,
  overview = false,
  tools,
  footer,
}: {
  data?: Visibility
  overview?: boolean
  tools?: ReactNode
  footer?: ReactNode
}) {
  const { t, site, openSite, path } = usePage()
  const [more, setMore] = useState(false)
  const { expanded, toggle } = useDetailRow()
  const sample = !data
  const rows: PromptRow[] = data
    ? data.questions.map((q) => promptResults(q, data.observations))
    : examplePrompts
  const total = sample ? 24 : rows.length
  const shown = more ? rows : rows.slice(0, 5)
  const sortable = !sample && !overview && shown.length === rows.length && rows.length > 1
  return (
    <Panel
      className="table-panel vis-table vis-prompts"
      title={
        overview ? (
          <>
            {t('aiPrompts')} <span className="sub">{total}</span>
          </>
        ) : undefined
      }
      tools={
        overview && (
          <Button variant="ghost" onClick={() => openSite(site, '/ki/prompts')}>
            {t('visFilterAll')} <Icon name="next" />
          </Button>
        )
      }
    >
      {!overview && (tools ?? <TableTools count={total} sample={sample} />)}
      <DataTable
        caption={t('aiPrompts')}
        rows={shown}
        identify={(row) => row.id}
        detail={(r) =>
          r.id === expanded && (
            <div className="feature-row split">
              <span>
                {t('visPlace')} <strong>{r.rank ?? '–'}</strong>
              </span>
              <span>
                {t('visSourceTitle')} <strong>{r.sources ?? '–'}</strong>
              </span>
            </div>
          )
        }
        columns={[
          {
            id: 'prompt',
            title: t('visQuestion'),
            mobile: true,
            ...(sortable && { sort: (r: PromptRow) => r.text }),
            display: (r) => {
              const question = r.question
              return question ? (
                <div>
                  <Button
                    className="vis-question"
                    variant="link"
                    onClick={() =>
                      openSite(site, '/ki/prompts', {
                        entry: question.id,
                        ...(path === '/ki/tracking' ? { origin: 'tracking' as const } : {}),
                      })
                    }
                  >
                    <bdi>{r.text}</bdi>
                  </Button>
                  {!overview && (
                    <div className="sub">
                      <bdi>{question.body.brand}</bdi> · {question.body.market} ·{' '}
                      {question.body.language.toUpperCase()} ·{' '}
                      {t(question.body.tracked ? 'visTracked' : 'visDisabled')}
                    </div>
                  )}
                </div>
              ) : (
                <bdi>{r.text}</bdi>
              )
            },
          },
          {
            id: 'hit',
            title: t('visMention'),
            mobile: true,
            ...(sortable && { sort: (r: PromptRow) => (r.total ? r.mentions / r.total : -1) }),
            display: (r) => (
              <div className="vis-hit">
                {!r.total ? (
                  '–'
                ) : r.mentions ? (
                  t('visHits', { shown: r.mentions, total: r.total })
                ) : (
                  <Badge tone="amber">{t('visMiss')}</Badge>
                )}
                {toggle(r.id, r.text)}
              </div>
            ),
          },
          {
            id: 'rank',
            title: t('visPlace'),
            display: (r) => r.rank ?? '–',
            ...(sortable && { sort: (r: PromptRow) => r.rank ?? Infinity }),
          },
          {
            id: 'sources',
            title: t('visSourceTitle'),
            numeric: true,
            display: (r) => r.sources ?? '–',
            ...(sortable && { sort: (r: PromptRow) => r.sources ?? -1 }),
          },
        ]}
        empty={<Notice title={t('docEmptyFilter')} icon="search" />}
      />
      {shown.length > 0 && (
        <Foot
          shown={shown.length}
          total={total}
          expand={shown.length < rows.length ? () => setMore(true) : undefined}
        />
      )}
      {footer}
    </Panel>
  )
}

export function ModelTable({
  data,
  choose,
  selected,
}: {
  data?: Visibility
  choose?: (name: string) => void
  selected?: string
}) {
  const { t, locale } = usePage()
  const { expanded, toggle } = useDetailRow()
  const latest = (row: ModelRow) => (row.latest ? displayDate(row.latest, locale) : t('visSampleTime'))
  const partial =
    data && (data.observations.length < data.observationsTotal || data.questions.length < data.total)
  const rows: ModelRow[] = data ? byAssistant(data.observations) : exampleModels
  return (
    <Panel className="table-panel vis-table vis-models">
      <TableTools count={rows.length} sample={!data}>
        {data && <span className="sub">{t('visByModel')}</span>}
      </TableTools>
      <DataTable
        rows={rows}
        caption={t('visModels')}
        identify={(row) => row.name}
        detail={(row) =>
          row.name === expanded && (
            <div className="feature-row split">
              <span>
                {t('visWeek')} <Delta value={partial ? null : row.week} />
              </span>
              <span>
                {t('visWhen')} {latest(row)}
              </span>
            </div>
          )
        }
        columns={[
          {
            id: 'model',
            title: t('visModelShort'),
            mobile: true,
            ...(data && { sort: (r: ModelRow) => r.name }),
            display: (r) =>
              choose ? (
                <Button variant="link" aria-pressed={selected === r.name} onClick={() => choose(r.name)}>
                  {r.name}
                </Button>
              ) : (
                r.name
              ),
          },
          {
            id: 'hit',
            title: t('visFound'),
            mobile: true,
            ...(data && { sort: (r: ModelRow) => r.mentions / r.total }),
            display: (r) => (
              <div className="vis-hit">
                {r.mentions + ' ' + t('visDenominator', { total: r.total })}
                {toggle(r.name, r.name)}
              </div>
            ),
          },
          {
            id: 'week',
            title: t('visWeek'),
            ...(data && !partial && { sort: (r: ModelRow) => r.week ?? -Infinity }),
            display: (r) => <Delta value={partial ? null : r.week} />,
          },
          {
            id: 'date',
            title: t('visWhen'),
            numeric: true,
            ...(data && { sort: (r: ModelRow) => r.latest ?? 0 }),
            display: latest,
          },
        ]}
        empty={<Notice title={t('visEmptyAnswers')} description={t('visMissing')} icon="bot" />}
      />
      {!!rows.length && <Foot total={rows.length} shown={rows.length} />}
    </Panel>
  )
}

export function VisibilityOverview({ data }: { data?: Visibility }) {
  const { t } = usePage()
  const sample = !data
  const models: ModelRow[] = data ? byAssistant(data.observations).slice(0, 3) : exampleModels
  const partial =
    data && (data.observations.length < data.observationsTotal || data.questions.length < data.total)
  const { count, total, week } = data
    ? promptCounts(data.observations)
    : { count: 9, total: 24, week: 1 }
  const trend = data ? dailyMentions(data.observations, 'prompts') : []
  const series = sample
    ? [55, 54, 53, 53, 57, 59, 67, 68, 67, 61, 59, 56]
    : trend.every((d) => d.value !== null)
      ? trend.flatMap((d) => d.value ?? [])
      : []
  const items = [
    {
      name: t('visFound'),
      value: total ? count : '–',
      unit: total ? t('visDenominator', { total }) : '',
      week: partial ? null : week,
    },
    ...models.map((row) => ({
      name: row.name,
      value: row.mentions,
      unit: t(row.mentions === 1 ? 'visQuestion' : 'aiPrompts'),
      week: partial ? null : row.week,
    })),
  ]
  return (
    <>
      <div className="vis-overview measure-grid" role="group" aria-label={t('visibility')}>
        {items.map((item, i) => (
          <div className="vis-metric" key={i}>
            <div className="monitor-name">
              <bdi>{item.name}</bdi>
              {!i &&
                (sample ? (
                  <Badge tone="blue" icon="eye">
                    {t('msExampleSite')}
                  </Badge>
                ) : (
                  <small>{t('visTracker')}</small>
                ))}
            </div>
            <div className="monitor-value">
              <strong className="figure">{item.value}</strong>
              <small>{item.unit}</small>
            </div>
            <div className="monitor-foot">
              <span title={t('visWeek')}>
                <Delta value={item.week} />
              </span>
              {!i && series.length > 1 && <Trend label={t('visPerDay')} values={series} />}
            </div>
          </div>
        ))}
      </div>
      <PromptTable {...(data ? { data } : {})} overview />
    </>
  )
}
