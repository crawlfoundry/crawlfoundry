import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  Button,
  Check,
  DataTable,
  Field,
  Icon,
  Panel,
  SourcedValue,
  Trend,
  type Column,
} from '@crawlfoundry/ui'
import { Topic } from '@crawlfoundry/contracts/visibility'
import type { MeasuredTopic, MeasuredTopics } from '@crawlfoundry/contracts/visibility-measured'
import { usePage, type Search } from './context.ts'
import { Pages } from './documents.tsx'
import type { Locale } from './messages.ts'
import { brandOf, type Names } from './visibility-figures.ts'
import { share, ShareBar, toneOf } from './visibility-parts.tsx'
import { Delta } from './overview-ai-parts.tsx'
import { sameTopic, type Chosen, type TopicMarks } from './visibility-topics-query.ts'

type Sort = NonNullable<Search['kiSort']>
const perPage = 25
const sortValue = (row: MeasuredTopic, by: Sort) => {
  if (by === 'important') return Number(row.important)
  if (by === 'searches') return row.demand.searches
  return by === 'share' ? row.mentionedPercent : row[by]
}
// Questions without a topic stay last, and so does a value nobody knows, in either direction.
function sorted(rows: readonly MeasuredTopic[], by: Sort, descending: boolean, locale: Locale) {
  return [...rows].sort((a, b) => {
    if (a.topic === null || b.topic === null) return a.topic === null ? 1 : -1
    const [x, y] = [sortValue(a, by), sortValue(b, by)]
    const order =
      x === y
        ? 0
        : x === null
          ? 1
          : y === null
            ? -1
            : (typeof x === 'string' || typeof y === 'string'
                ? String(x).localeCompare(String(y), locale)
                : x - y) * (descending ? -1 : 1)
    return order || b.answers - a.answers || a.topic.localeCompare(b.topic, locale)
  })
}

export function TopicTable({
  data,
  chosen,
  show,
  picked,
  pick,
  naming,
  rename,
  save,
  questionsOf,
  pending,
  problem,
  marks,
  assign,
  names,
}: {
  data: MeasuredTopics
  // What the brands are called.
  names: Names
  chosen: Chosen
  show: (topic: string | null) => void
  picked: ReadonlySet<string>
  pick: (topics: ReadonlySet<string>) => void
  naming: string | undefined
  rename: (topic: string | undefined) => void
  save: (from: string, to: string) => void
  questionsOf: (topics: readonly string[]) => number
  pending: boolean
  problem: ReactNode
  marks: TopicMarks
  assign: () => void
}) {
  const { t, locale, path, search, go, site } = usePage()
  const [text, find] = useState('')
  const by = search.kiSort ?? 'questions'
  const descending = search.direction !== 'asc'
  const words = text.trim().toLocaleLowerCase(locale)
  const many = data.topics.length > perPage
  const only = search.kiMark === 'important'
  const sought = many ? words : ''
  const found = sorted(
    data.topics
      .map((row) => ({ ...row, important: row.topic !== null && marks.placed(row.topic) }))
      .filter(
        ({ topic, important }) =>
          (!only && !sought) ||
          (topic !== null &&
            (topic === naming ||
              ((!only || important) && topic.toLocaleLowerCase(locale).includes(sought)))),
      ),
    by,
    descending,
    locale,
  )
  // The field for a new name opens where the topic is, also on another page.
  const at = naming === undefined ? -1 : found.findIndex((row) => row.topic === naming)
  const page =
    at < 0
      ? Math.min(search.page ?? 1, Math.max(1, Math.ceil(found.length / perPage)))
      : Math.floor(at / perPage) + 1
  const rows = found.slice((page - 1) * perPage, page * perPage)
  const turn = (next: number) => go(path, { ...search, page: next > 1 ? next : undefined }, true)
  const n = (value: number) => value.toLocaleString(locale)
  const visible = rows.flatMap(({ topic }) => (topic === null ? [] : [topic]))
  const every = !!visible.length && visible.every((topic) => picked.has(topic))
  const toggle = (topics: string[], on: boolean) => {
    const next = new Set(picked)
    for (const topic of topics)
      if (on) next.add(topic)
      else next.delete(topic)
    pick(next)
  }

  const star = (topic: string | null) => {
    if (topic === null) return null
    const on = marks.of(topic)
    if (site.canStart)
      return (
        <Button
          variant="ghost"
          icon="star"
          className="icon-only kt-star"
          aria-pressed={on}
          aria-label={t('ktMarkOne', { name: topic })}
          title={t(on ? 'ktUnmark' : 'ktMark')}
          onClick={() => marks.set({ topics: [topic], important: !on })}
        />
      )
    return (
      on && (
        <span className="kt-star" title={t('ktImportant')}>
          <Icon name="star" />
          <span className="sr">{t('ktImportant')}</span>
        </span>
      )
    )
  }
  const select: Column<MeasuredTopic> = {
    id: 'pick',
    title: t('ktSelectAll'),
    mobile: true,
    header: (
      <Check
        label={t('ktSelectAll')}
        hiddenLabel
        checked={every}
        disabled={!visible.length}
        change={(on) => toggle(visible, on)}
      />
    ),
    display: ({ topic }) =>
      topic !== null && (
        <Check
          label={t('ktSelect', { name: topic })}
          hiddenLabel
          checked={picked.has(topic)}
          change={(on) => toggle([topic], on)}
        />
      ),
  }
  const column = (
    id: Sort,
    title: string,
    display: (row: MeasuredTopic) => ReactNode,
    extra: { mobile?: boolean; numeric?: boolean } = { numeric: true },
  ): Column<MeasuredTopic> => ({
    ...extra,
    ...{ id, title, display },
    sort: (row) => sortValue(row, id) ?? '',
    sortLabel: t('ktSortBy', { column: title }),
  })
  const columns: Column<MeasuredTopic>[] = [
    ...(site.canStart ? [select] : []),
    {
      ...column('important', t('ktMarkColumn'), ({ topic }) => star(topic), {}),
      header: <Icon name="star" />,
    },
    column(
      'topic',
      t('ktTopic'),
      (row) =>
        row.topic !== null && row.topic === naming ? (
          <Rename
            topic={row.topic}
            names={data.names}
            questionsOf={questionsOf}
            pending={pending}
            save={save}
            close={() => rename(undefined)}
          />
        ) : (
          <div className="kt-topic">
            <Button
              variant="link"
              className={row.topic === null ? 'kt-name kt-without' : 'kt-name'}
              aria-pressed={sameTopic(row.topic, chosen)}
              title={row.topic ?? undefined}
              onClick={() => show(row.topic)}
            >
              <bdi>{row.topic ?? t('ktWithout')}</bdi>
            </Button>
            {row.topic !== null && site.canStart && (
              <Button
                variant="ghost"
                icon="edit"
                className="icon-only kt-edit"
                aria-label={t('ktRenameOne', { name: row.topic })}
                title={t('ktRename')}
                onClick={() => rename(row.topic ?? undefined)}
              />
            )}
            {star(row.topic)}
          </div>
        ),
      { mobile: true },
    ),
    column(
      'share',
      t('kvNamed'),
      (row) => {
        const tone = toneOf(row.mentionedPercent)
        return (
          <span className="kt-share">
            <SourcedValue
              tip={{
                title: row.topic ?? t('ktWithout'),
                rows: [
                  { name: t('kvNamed'), value: t('kvOf', { part: row.mentioned, whole: row.answers }) },
                  { name: t('kvCited'), value: t('kvOf', { part: row.cited, whole: row.answers }) },
                ],
              }}
            >
              <ShareBar percent={row.mentionedPercent} look={tone ? 'kv-' + tone : ''} />
              <strong className={tone && 'kv-' + tone}>{share(row.mentionedPercent, locale)}</strong>
            </SourcedValue>
            {!!row.stakes.length && <Worth stakes={row.stakes} />}
          </span>
        )
      },
      { mobile: true },
    ),
    column('change', t('kvChangeColumn'), (row) =>
      row.change === null ? (
        <span className="sub">–</span>
      ) : (
        <Delta value={row.change} title={t('kvPoints')} />
      ),
    ),
    {
      id: 'course',
      title: t('kvCourse'),
      numeric: true,
      display: (row) => (
        <Trend
          label={t('kvCourse') + ': ' + (row.topic ?? t('ktWithout'))}
          values={row.points.flatMap(({ mentionedPercent }) => mentionedPercent ?? [])}
        />
      ),
    },
    {
      id: 'leader',
      title: t('kvLeader'),
      display: ({ leader }) =>
        leader ? (
          <span className={'kt-leader ' + brandOf(names, leader.domain, leader.own).look}>
            <i aria-hidden="true" />
            <bdi title={leader.domain}>{brandOf(names, leader.domain, leader.own).name}</bdi>
            <span className="sub">{share(leader.mentionedPercent, locale)}</span>
          </span>
        ) : (
          <span className="sub">–</span>
        ),
    },
    ...(data.demand === 'closed'
      ? []
      : [
          column('searches', t('ktSearches'), ({ topic, demand, stakes }) =>
            topic === null ? (
              '–'
            ) : demand.searches === null ? (
              <span
                className="sub"
                title={
                  demand.keywords
                    ? t('ktSearchesTitle', { keywords: demand.keywords, measured: 0 })
                    : t('ktSearchesNone')
                }
              >
                {t('ktUnknown')}
              </span>
            ) : (
              <span
                className={stakes.includes('searches') ? 'kt-high' : undefined}
                title={t('ktSearchesTitle', { keywords: demand.keywords, measured: demand.measured })}
              >
                {n(demand.searches)}
              </span>
            ),
          ),
        ]),
    column('questions', t('kvTabQuestions'), (row) => n(row.questions)),
  ]
  return (
    <Panel
      className="kt-table"
      title={t('ktTopics')}
      tools={
        <div className="kt-tools">
          {many && (
            <Field
              label={t('ktFind')}
              value={text}
              maxLength={80}
              change={(next) => {
                find(next)
                if (page > 1) turn(1)
              }}
            />
          )}
          <Button
            icon="star"
            className="kt-only"
            aria-pressed={only}
            disabled={!only && !data.names.some(({ topic }) => marks.of(topic))}
            title={t('ktMarkNote')}
            onClick={() =>
              go(path, { ...search, kiMark: only ? undefined : 'important', page: undefined }, true)
            }
          >
            {t('ktOnly')}
          </Button>
          {site.canStart && (
            <Button icon="tag" onClick={assign}>
              {t('ktAssign')}
            </Button>
          )}
        </div>
      }
    >
      {problem}
      <DataTable
        caption={t('ktTopics')}
        rows={rows}
        columns={columns}
        identify={(row) => row.topic ?? '\u0000'}
        marked={(row) => sameTopic(row.topic, chosen)}
        pick={(row) => {
          if (row.topic === null || row.topic !== naming) show(row.topic)
        }}
        empty={<p className="sub kt-none">{t(only && !sought ? 'ktMarkNone' : 'ktFindNone')}</p>}
        serverSort={{
          column: by,
          descending,
          change: (id, down) =>
            go(
              path,
              {
                ...search,
                kiSort: columns.some((entry) => entry.id === id) ? (id as Sort) : undefined,
                direction: down ? undefined : 'asc',
                page: undefined,
              },
              true,
            ),
        }}
      />
      <Pages page={page} total={found.length} limit={perPage} change={turn} />
    </Panel>
  )
}

function Worth({ stakes }: { stakes: MeasuredTopic['stakes'] }) {
  const { t } = usePage()
  const text = t(`ktWorth_${stakes.length > 1 ? 'both' : (stakes[0] ?? 'answers')}`)
  return (
    <span className="kt-worth" title={text}>
      <Icon name="target" />
      <span className="sr">{text}</span>
    </span>
  )
}

// The row keeps its height: what a used name means floats below the field.
function Rename({
  topic,
  names,
  questionsOf,
  pending,
  save,
  close,
}: {
  topic: string
  names: MeasuredTopics['names']
  questionsOf: (topics: readonly string[]) => number
  pending: boolean
  save: (from: string, to: string) => void
  close: () => void
}) {
  const { t } = usePage()
  const [name, change] = useState(topic)
  const form = useRef<HTMLFormElement>(null)
  useLayoutEffect(() => {
    const field = form.current?.querySelector('input')
    field?.focus({ preventScroll: true })
    field?.select()
  }, [])
  const next = Topic.safeParse(name)
  const other = next.success
    ? names.find((row) => sameTopic(row.topic, next.data) && !sameTopic(row.topic, topic))
    : undefined
  const label = t(other ? 'ktJoin' : 'save')
  return (
    <form
      ref={form}
      className="kt-rename"
      onKeyDown={(event) => {
        if (event.key === 'Escape') close()
      }}
      onSubmit={(event) => {
        event.preventDefault()
        if (!next.success || pending) return
        if (next.data === topic) close()
        else save(topic, other?.topic ?? next.data)
      }}
    >
      <Field type="text" label={t('ktNewName')} value={name} maxLength={80} change={change} />
      <Button
        type="submit"
        icon={pending ? 'loading' : other ? 'layers' : 'check'}
        className="icon-only"
        disabled={!next.success || pending}
        aria-label={label}
        title={label}
      />
      <Button
        variant="ghost"
        icon="close"
        className="icon-only"
        aria-label={t('cancel')}
        title={t('cancel')}
        onClick={close}
      />
      {other && (
        <p className="kt-hint" role="status">
          {t('ktExists', { name: other.topic, count: questionsOf([topic, other.topic]) })}
        </p>
      )}
    </form>
  )
}
