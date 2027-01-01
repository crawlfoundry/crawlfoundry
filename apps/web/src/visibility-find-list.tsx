import type { ReactNode } from 'react'
import { Button, Check, DataTable, Icon, type Column } from '@crawlfoundry/ui'
import { AiRequests } from './ai-requests.tsx'
import { usePage } from './context.ts'
import { useIdeaSource } from './keyword-discovery-source.tsx'
import { SourceMarks, TrendCell, type sourceLabels } from './keyword-discovery-table.tsx'
import type { Found } from './visibility-find-data.ts'
import {
  groupStep,
  linesOf,
  wordings,
  type FindSort,
  type Group,
  type Line,
  type Similar,
} from './visibility-find-rows.ts'

export const groupLabels = {
  demand: ['kfDemand', 'kfDemandNote'],
  unknown: ['kdGroupUnknown', 'kfUnknownNote'],
  low: ['kdGroupLow', 'kfLowNote'],
  unrelated: ['kdGroupUnrelated', 'kfUnrelatedNote'],
} as const satisfies Record<Group, readonly [string, string]>

// What the person opened or asked to see more of. It belongs to this visit, not to the address.
export type Unfolded = {
  groups: ReadonlySet<Group>
  questions: ReadonlySet<string>
  shown: Partial<Record<Group, number>>
}
export const folded: Unfolded = { groups: new Set(), questions: new Set(), shown: {} }
function flip<T>(all: ReadonlySet<T>, one: T) {
  const next = new Set(all)
  if (!next.delete(one)) next.add(one)
  return next
}

// Known already: watched here, or a keyword of the website.
export function KnownMark({ watched, saved }: { watched: boolean; saved: boolean }) {
  const { t } = usePage()
  if (!watched && !saved) return null
  const label = [watched && t('kfIsWatched'), saved && t('kfIsSaved')].filter(Boolean).join('\n')
  return (
    <span className="kf-known" role="img" aria-label={label} title={label}>
      <Icon name="check" />
    </span>
  )
}

// Searches at Google in a month. A dash says why there is no number, a checked zero is one.
export function Searches({ row }: { row: Pick<Similar, 'metrics'> }) {
  const { t, locale } = usePage()
  const { figure } = useIdeaSource()
  const { metrics } = row
  const volume = metrics?.volume ?? null
  if (!metrics || volume === null)
    return (
      <span className="sub" title={t(metrics ? 'kdNoVolume' : 'kdNotLoaded')}>
        –
      </span>
    )
  return <>{figure(metrics, 'volume', volume.toLocaleString(locale))}</>
}

export function FindList({
  found,
  by,
  sort,
  only,
  unfolded,
  unfold,
  opened,
  open,
  picked,
  pick,
  watched,
  labels,
  empty,
}: {
  found: Found
  by: FindSort | undefined
  sort: (by: FindSort | undefined) => void
  only: boolean
  unfolded: Unfolded
  unfold: (next: Unfolded) => void
  // The question beside the list.
  opened: string | undefined
  open: (key: string | undefined) => void
  picked: ReadonlySet<string>
  pick: (keys: ReadonlySet<string>) => void
  watched: (row: Similar) => boolean
  labels: typeof sourceLabels
  // In front of the rows, if a source brought nothing.
  empty: ReactNode
}) {
  const { t, locale } = usePage()
  const lines = linesOf({
    ...{ rows: found.rows, groups: found.groups, by, only, locale },
    ...{ open: unfolded.groups, unfolded: unfolded.questions, shown: unfolded.shown },
  })
  const questions = lines.filter((line) => line.kind === 'question')
  const every = questions.length > 0 && questions.every((line) => picked.has(line.id))
  const toggle = (keys: readonly string[], on: boolean) => {
    const next = new Set(picked)
    for (const key of keys)
      if (on) next.add(key)
      else next.delete(key)
    pick(next)
  }
  const openGroup = (group: Group) => unfold({ ...unfolded, groups: flip(unfolded.groups, group) })
  const showMore = (group: Group) =>
    unfold({
      ...unfolded,
      shown: { ...unfolded.shown, [group]: (unfolded.shown[group] ?? groupStep) + groupStep },
    })
  // Keep the searches beside AI requests even when every search count is missing.
  const all = wordings(found.rows)
  const asked = !opened && all.some((row) => row.aiRequests)
  const searches = asked || all.some((row) => row.metrics && row.metrics.volume !== null)
  const course = !opened && all.some((row) => (row.metrics?.trend.length ?? 0) > 1)
  const sorted = (title: string, first: number | string = 0) => ({
    sort: () => first,
    sortLabel: t('ztSortBy', { column: title }),
  })
  const ofQuestion = (line: Line, show: (row: Similar) => ReactNode) =>
    line.kind === 'question' ? show(line.row) : null
  const demandColumn = (id: 'volume' | 'ai'): Column<Line> => {
    const title = t(id === 'volume' ? 'ktSearches' : 'kfAiRequests')
    return {
      id,
      title,
      mobile: true,
      numeric: true,
      ...sorted(title),
      display: (line) =>
        ofQuestion(line, (row) => (
          <>
            {asked && (
              <span className="kf-label sub" aria-hidden="true">
                {title}
              </span>
            )}
            {id === 'volume' ? <Searches row={row} /> : <AiRequests row={row} />}
          </>
        )),
    }
  }
  const columns: Column<Line>[] = [
    {
      id: 'pick',
      title: t('kfPickAll'),
      mobile: true,
      header: (
        <Check
          hiddenLabel
          label={t('kfPickAll')}
          checked={every}
          change={(on) =>
            toggle(
              questions.map((line) => line.id),
              on,
            )
          }
        />
      ),
      display: (line) =>
        ofQuestion(line, (row) => (
          <Check
            hiddenLabel
            label={t('ztSelectRow', { name: row.phrase })}
            checked={picked.has(row.key)}
            change={(on) => toggle([row.key], on)}
          />
        )),
    },
    {
      id: 'question',
      title: t('kvQuestion'),
      mobile: true,
      ...sorted(t('kvQuestion'), ''),
      display: (line) => {
        if (line.kind === 'more')
          return (
            <Button variant="link" className="kf-more" onClick={() => showMore(line.group)}>
              {t('kfShowMore', { count: Math.min(groupStep, line.left) })}
            </Button>
          )
        if (line.kind === 'group') {
          const [name, note] = groupLabels[line.group]
          return (
            <Button
              variant="link"
              className="kf-group"
              aria-expanded={line.open}
              onClick={() => openGroup(line.group)}
            >
              <Icon name={line.open ? 'expand' : 'next'} />
              <span title={t(note)}>{t(name)}</span>
              <span className="sub">{line.count.toLocaleString(locale)}</span>
            </Button>
          )
        }
        const { row, similar, under } = line
        const wide = unfolded.questions.has(row.key)
        return (
          <span className={'kf-name' + (under ? ' under' : '')}>
            <Button
              variant="link"
              className="kv-item"
              aria-expanded={row.key === opened}
              onClick={() => open(row.key)}
            >
              <bdi>{row.phrase}</bdi>
            </Button>
            <KnownMark watched={watched(row)} saved={row.saved} />
            {similar > 0 && (
              <Button
                variant="link"
                className="kf-similar"
                aria-expanded={wide}
                title={t('kfSimilarNote')}
                onClick={() => unfold({ ...unfolded, questions: flip(unfolded.questions, row.key) })}
              >
                {t('kfSimilar', { count: similar })}
              </Button>
            )}
          </span>
        )
      },
    },
    ...(searches ? [demandColumn('volume')] : []),
    ...(asked ? [demandColumn('ai')] : []),
    ...(course
      ? [
          {
            id: 'trend',
            title: t('kvCourse'),
            numeric: true,
            ...sorted(t('kvCourse')),
            display: (line: Line) =>
              ofQuestion(line, (row) => <TrendCell trend={row.metrics?.trend ?? []} />),
          },
        ]
      : []),
    ...(opened
      ? []
      : [
          {
            id: 'source',
            title: t('kfSource'),
            display: (line: Line) =>
              ofQuestion(line, (row) => <SourceMarks sources={row.sources} labels={labels} />),
          },
        ]),
  ]
  return (
    <>
      {empty}
      {lines.length > 0 && (
        <DataTable
          caption={t('kvTabQuestions')}
          rows={lines}
          columns={columns}
          identify={(line) => line.id}
          marked={(line) => line.kind === 'question' && line.id === opened}
          pick={(line) => {
            if (line.kind === 'group') openGroup(line.group)
            else if (line.kind === 'more') showMore(line.group)
            else open(line.id === opened ? undefined : line.id)
          }}
          empty={null}
          serverSort={{
            column: by?.replace('-', '') ?? '',
            descending: !!by?.startsWith('-'),
            change: (column, descending) => {
              const name = (descending ? '-' : '') + column
              sort(sorts.find((one) => one === name))
            },
          }}
        />
      )}
      {only && !found.groups.demand && <p className="kv-none sub">{t('kvNoHits')}</p>}
    </>
  )
}
const sorts = [
  ...(['question', '-question', 'volume', '-volume'] as const),
  ...(['trend', '-trend', 'ai', '-ai'] as const),
]
