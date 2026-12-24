import { useState, type ReactNode } from 'react'
import { Badge, Button, DataTable, Notice, Panel } from '@crawlfoundry/ui'
import type { Visibility, Question } from '@crawlfoundry/contracts/visibility'
import { displayDate, usePage } from './context.ts'
import { byAssistant, promptResults } from './visibility-data.ts'

type PromptRow = Omit<ReturnType<typeof promptResults>, 'question' | 'id'> & {
  id: string
  question?: Question
}
type ModelRow = { name: string; mentions: number; total: number; week: number | null; latest?: number }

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
export function TableTools({ count, children }: { count: number; children?: ReactNode }) {
  const { t } = usePage()
  return (
    <div className="toolbar">
      <span className="vis-count">{t('visAll', { count })}</span>
      {children}
    </div>
  )
}
export function PromptTable({
  data,
  tools,
  footer,
}: {
  data: Visibility
  tools?: ReactNode
  footer?: ReactNode
}) {
  const { t, site, openSite, path } = usePage()
  const [more, setMore] = useState(false)
  const { expanded, toggle } = useDetailRow()
  const rows: PromptRow[] = data.questions.map((q) => promptResults(q, data.observations))
  const total = rows.length
  const shown = more ? rows : rows.slice(0, 5)
  const sortable = shown.length === rows.length && rows.length > 1
  return (
    <Panel className="table-panel vis-table vis-prompts">
      {tools ?? <TableTools count={total} />}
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
                  <div className="sub">
                    <bdi>{question.body.brand}</bdi> · {question.body.market} ·{' '}
                    {question.body.language.toUpperCase()} ·{' '}
                    {t(question.body.tracked ? 'visTracked' : 'visDisabled')}
                  </div>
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
  data: Visibility
  choose?: (name: string) => void
  selected?: string
}) {
  const { t, locale } = usePage()
  const { expanded, toggle } = useDetailRow()
  const latest = (row: ModelRow) => (row.latest ? displayDate(row.latest, locale) : '–')
  const partial = data.observations.length < data.observationsTotal || data.questions.length < data.total
  const rows: ModelRow[] = byAssistant(data.observations)
  return (
    <Panel className="table-panel vis-table vis-models">
      <TableTools count={rows.length}>
        <span className="sub">{t('visByModel')}</span>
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
            sort: (r: ModelRow) => r.name,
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
            sort: (r: ModelRow) => r.mentions / r.total,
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
            ...(!partial && { sort: (r: ModelRow) => r.week ?? -Infinity }),
            display: (r) => <Delta value={partial ? null : r.week} />,
          },
          {
            id: 'date',
            title: t('visWhen'),
            numeric: true,
            sort: (r: ModelRow) => r.latest ?? 0,
            display: latest,
          },
        ]}
        empty={<Notice title={t('visEmptyAnswers')} description={t('visMissing')} icon="bot" />}
      />
      {!!rows.length && <Foot total={rows.length} shown={rows.length} />}
    </Panel>
  )
}
