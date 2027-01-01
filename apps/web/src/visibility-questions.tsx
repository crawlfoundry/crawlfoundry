import { useEffect, useState } from 'react'
import {
  Button,
  Check,
  DataTable,
  Field,
  Pager,
  Segments,
  Select,
  SelectionBar,
  Trend,
  type Column,
} from '@crawlfoundry/ui'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  MeasuredQuestionSort,
  type MeasuredQuestion,
  type MeasuredQuestions,
  type MeasuredQuestionsQuery,
} from '@crawlfoundry/contracts/visibility-measured'
import { usePage, type Search } from './context.ts'
import { euro } from './order-money.tsx'
import { Delta } from './overview-ai-parts.tsx'
import { pagerText } from './overview-pager.ts'
import { ResultPanel } from './feature-state.tsx'
import { ExportAnswers } from './visibility-answer-export.tsx'
import { measureOrder, useBuy } from './visibility-buy.tsx'
import { useQuestions, useTopics, type Area } from './visibility-measured.ts'
import { CellValue, Rated, share, shortName, speakerName, toneOf } from './visibility-parts.tsx'
import { DeleteQuestions, useChangeQuestions } from './visibility-question-change.tsx'
import { QuestionDetail } from './visibility-question-detail.tsx'
import { SaveQuestions } from './visibility-question-save.tsx'
import { QuestionModes } from './visibility-modes.tsx'
import { Split } from './visibility-split.tsx'

type Show = NonNullable<Search['kfShow']> | 'all'
const views = ['all', 'missing', 'won', 'lost', 'open'] as const
const labels = {
  all: 'kvAll',
  missing: 'kvNoMention',
  won: 'kvWon',
  lost: 'kvLost',
  open: 'kvOpen',
  paused: 'kvPaused',
} as const
const sizes = ['10', '50', '100'] as const
// More columns than this do not fit beside the question. The total counts every assistant.
const mostColumns = 6
const fewColumns = 3

// The question of the address, whatever filter is on.
const opened = (search: Search) => DocumentId.safeParse(search.entry).data

export function Questions({
  area,
  say,
  closeExport,
}: {
  area: Area
  closeExport: (() => void) | undefined
  // Names what just happened, below the page.
  say: (text: string) => void
}) {
  const { t, path, search, go, site, openSite } = usePage()
  const [text, write] = useState(search.kfText ?? '')
  const [picked, pick] = useState<ReadonlyMap<DocumentId, MeasuredQuestion>>(new Map())
  const show: Show = search.kfShow ?? 'all'
  const tracked = show !== 'paused'
  const query: MeasuredQuestionsQuery = {
    tracked,
    show: show === 'paused' ? 'all' : show,
    text: search.kfText ?? '',
    ...(search.kiWithout ? { topic: null } : search.kiTopic && { topic: search.kiTopic }),
    sort: MeasuredQuestionSort.safeParse(search.kfSort).data ?? 'added',
    descending: search.direction !== 'asc',
    page: search.page ?? 1,
    size: (search.kfSize ? Number(search.kfSize) : 25) as 10 | 25 | 50 | 100,
  }
  const list = useQuestions(query, tracked ? 'list' : 'paused-list')
  const paused = useQuestions({ tracked: false, size: 10 }, 'paused')
  const topics = useTopics({}, area.page.questions.length > 1)
  const entry = opened(search)
  // The list keeps its place in history, an open question gets one of its own.
  const change = (patch: Partial<Search>) => go(path, { ...search, page: undefined, ...patch }, true)
  const open = (id: DocumentId | undefined) =>
    openSite(site, '/ki/prompts', { ...listed(search), entry: id })
  useEffect(() => write(search.kfText ?? ''), [search.kfText])
  useEffect(() => {
    if (text === (search.kfText ?? '')) return
    const timer = setTimeout(() => change({ kfText: text || undefined }), 300)
    return () => clearTimeout(timer)
  })
  const waiting = paused.data?.total ?? 0
  const counts = list.data?.counts
  const names = topics.data?.names ?? []
  const narrowed = show !== 'all' || !!(search.kfText || search.kiTopic || search.kiWithout)
  const rows = list.data?.rows ?? []
  const at = rows.findIndex((row) => row.prompt === entry)
  return (
    <>
      <Split
        label={t('kvTabQuestions')}
        head={
          <>
            {site.modules?.includes('keywords') && (
              <QuestionModes mode="watched" count={area.page.questions.length} />
            )}
            <Field
              type="search"
              label={t('kvFind')}
              placeholder={t('kvFind')}
              maxLength={200}
              value={text}
              change={write}
            />
            <Segments<Show>
              label={t('kvShow')}
              value={show}
              options={[
                ...views.filter((view) => view !== 'open' || !!counts?.open || show === 'open'),
                ...(waiting || show === 'paused' ? (['paused'] as const) : []),
              ].map((view) => {
                const count = view === 'paused' ? waiting : tracked ? counts?.[view] : undefined
                return {
                  value: view,
                  label: t(labels[view]) + (count === undefined ? '' : ' ' + count),
                }
              })}
              change={(value) => change({ kfShow: value === 'all' ? undefined : value })}
            />
            {(names.length > 0 || search.kiTopic || search.kiWithout) && (
              <Select
                label={t('ktTopic')}
                value={search.kiWithout ? 'without' : search.kiTopic ? 'topic:' + search.kiTopic : ''}
                options={[
                  { value: '', label: t('ktAll') },
                  ...names.map(({ topic }) => ({ value: 'topic:' + topic, label: topic })),
                  { value: 'without', label: t('ktWithout') },
                ]}
                change={(value) =>
                  change({
                    kiTopic: value.startsWith('topic:') ? value.slice(6) : undefined,
                    kiWithout: value === 'without' ? 'topic' : undefined,
                  })
                }
              />
            )}
          </>
        }
        list={
          <ResultPanel query={list}>
            {(data) => (
              <Table
                data={data}
                query={query}
                narrow={!!entry}
                entry={entry}
                open={open}
                picked={picked}
                pick={pick}
                change={change}
                empty={
                  narrowed ? (
                    <div className="kv-none">
                      <strong>{t('kvNoHits')}</strong>
                      <Button
                        onClick={() =>
                          change({
                            kfShow: undefined,
                            kfText: undefined,
                            kiTopic: undefined,
                            kiWithout: undefined,
                          })
                        }
                      >
                        {t('kvReset')}
                      </Button>
                    </div>
                  ) : (
                    <p className="kv-none sub">{t('kvAllPaused')}</p>
                  )
                }
              />
            )}
          </ResultPanel>
        }
        detail={
          entry && (
            <QuestionDetail
              key={entry}
              id={entry}
              area={area}
              before={at > 0 ? rows[at - 1]?.prompt : undefined}
              after={at >= 0 ? rows[at + 1]?.prompt : undefined}
              open={open}
              say={say}
            />
          )
        }
      />
      {closeExport && <ExportAnswers prompts={rows.map((row) => row.prompt)} close={closeExport} />}
      {picked.size > 0 && (
        <Picked
          area={area}
          rows={[...picked.values()]}
          paused={!tracked}
          close={() => pick(new Map())}
          say={say}
        />
      )}
    </>
  )
}

// What the list keeps in the address while one question is open.
const listed = ({ kfShow, kfText, kfSort, kfSize, kiTopic, kiWithout, direction, page }: Search) => ({
  ...{ kfShow, kfText, kfSort, kfSize },
  ...{ kiTopic, kiWithout, direction, page },
})

function Table({
  data,
  query,
  narrow,
  entry,
  open,
  picked,
  pick,
  change,
  empty,
}: {
  data: MeasuredQuestions
  query: MeasuredQuestionsQuery
  narrow: boolean
  entry: DocumentId | undefined
  open: (id: DocumentId | undefined) => void
  picked: ReadonlyMap<DocumentId, MeasuredQuestion>
  pick: (rows: ReadonlyMap<DocumentId, MeasuredQuestion>) => void
  change: (patch: Partial<Search>) => void
  empty: React.ReactNode
}) {
  const { t, locale, site } = usePage()
  const { rows, assistants } = data
  const every = rows.length > 0 && rows.every((row) => picked.has(row.prompt))
  const toggle = (some: readonly MeasuredQuestion[], on: boolean) => {
    const next = new Map(picked)
    for (const row of some)
      if (on) next.set(row.prompt, row)
      else next.delete(row.prompt)
    pick(next)
  }
  const sorted = (title: string) => ({ sort: () => 0, sortLabel: t('ztSortBy', { column: title }) })
  const columns: Column<MeasuredQuestion>[] = [
    ...(site.canStart
      ? [
          {
            id: 'pick',
            title: t('ztSelectPage'),
            mobile: true,
            header: (
              <Check
                hiddenLabel
                label={t('ztSelectPage')}
                checked={every}
                change={(on) => toggle(rows, on)}
              />
            ),
            display: (row: MeasuredQuestion) => (
              <Check
                hiddenLabel
                label={t('ztSelectRow', { name: row.question })}
                checked={picked.has(row.prompt)}
                change={(on) => toggle([row], on)}
              />
            ),
          },
        ]
      : []),
    {
      id: 'text',
      title: t('kvQuestion'),
      mobile: true,
      ...sorted(t('kvQuestion')),
      display: (row) => (
        <Button
          variant="link"
          className="kv-item"
          aria-expanded={row.prompt === entry}
          onClick={() => open(row.prompt)}
        >
          <bdi>{row.question}</bdi>
          {row.topic && (
            <span className="sub">
              <bdi>{row.topic}</bdi>
            </span>
          )}
        </Button>
      ),
    },
    ...(narrow
      ? []
      : assistants.slice(0, mostColumns).map((assistant): Column<MeasuredQuestion> => {
          const name = speakerName(assistant)
          return {
            id: 'by:' + assistant.id,
            title: shortName(assistant),
            ...sorted(name),
            display: (row) => (
              <CellValue cell={row.cells.find((cell) => cell.assistant === assistant.id)} name={name} />
            ),
          }
        })),
    {
      id: 'share',
      title: t('kvNamed'),
      mobile: true,
      numeric: true,
      ...sorted(t('kvNamed')),
      display: (row) =>
        row.answers ? (
          <span title={share(row.mentionedPercent, locale)}>
            <Rated tone={toneOf(row.mentionedPercent)}>
              {t('kvOf', { part: row.mentioned, whole: row.answers })}
            </Rated>
          </span>
        ) : (
          <span className="sub" title={t('kvNotMeasured')}>
            –
          </span>
        ),
    },
    // With many assistants the arrows beside their places say the same.
    ...(narrow || assistants.length > fewColumns
      ? []
      : [
          {
            id: 'change',
            title: t('kvChangeColumn'),
            numeric: true,
            ...sorted(t('kvChangeColumn')),
            display: (row: MeasuredQuestion) =>
              row.change === null ? (
                <span className="sub">–</span>
              ) : (
                <Delta value={row.change} title={t('kvPoints')} />
              ),
          },
        ]),
    ...(narrow
      ? []
      : [
          {
            id: 'course',
            title: t('kvCourse'),
            numeric: true,
            display: (row: MeasuredQuestion) => (
              <Trend
                label={t('kvCourse') + ': ' + row.question}
                values={row.points.flatMap(({ answers, mentioned }) =>
                  answers ? [(100 * mentioned) / answers] : [],
                )}
              />
            ),
          },
        ]),
  ]
  return (
    <>
      <DataTable
        caption={t('kvTabQuestions')}
        rows={rows}
        columns={columns}
        identify={(row) => row.prompt}
        marked={(row) => row.prompt === entry}
        pick={(row) => open(row.prompt === entry ? undefined : row.prompt)}
        empty={empty}
        serverSort={{
          column: query.sort ?? 'added',
          descending: query.descending !== false,
          change: (column, descending) =>
            change({
              kfSort: MeasuredQuestionSort.safeParse(column).data,
              direction: descending ? undefined : 'asc',
            }),
        }}
      />
      {data.total > data.rows.length && (
        <Pager
          page={data.page}
          pageSize={data.size}
          total={data.total}
          sizes={[10, 25, 50, 100]}
          change={({ page, pageSize }) =>
            change({
              page: page > 1 ? page : undefined,
              kfSize: sizes.find((size) => Number(size) === pageSize),
            })
          }
          text={pagerText(t, locale)}
        />
      )}
    </>
  )
}

function Picked({
  area: { page, providers },
  rows,
  paused,
  close,
  say,
}: {
  area: Area
  rows: MeasuredQuestion[]
  paused: boolean
  close: () => void
  say: (text: string) => void
}) {
  const { t, locale, site } = usePage()
  const [removing, remove] = useState(false)
  const [saving, save] = useState(false)
  const { change, pending, problem } = useChangeQuestions(say)
  const buying = useBuy(page, [measureOrder(page, providers, rows)], close, !paused)
  const ids = rows.map((row) => row.prompt)
  return (
    <>
      <SelectionBar
        label={t('kvSelection')}
        count={t('ktSelected', { count: rows.length })}
        moreLabel={t('ktMore')}
        closeLabel={t('close')}
        close={close}
        actions={[
          ...(page.canBuy && !paused
            ? [
                {
                  id: 'measure',
                  label: t('kvMeasure'),
                  short: t('kvMeasure'),
                  icon: 'refresh' as const,
                  priority: 1,
                  busy: buying.pending,
                  disabled: !buying.ready,
                  price:
                    buying.cents === undefined
                      ? undefined
                      : buying.cents
                        ? t('ppAtMostPrice', { price: euro(buying.cents, locale) })
                        : t('vsFree'),
                  run: buying.buy,
                },
              ]
            : []),
          // A question that nobody asks any more has no keyword of its own.
          ...(!paused && site.canStart && site.modules?.includes('keywords')
            ? [
                {
                  id: 'save',
                  label: t('kdSaveToList'),
                  short: t('kdSaveToList'),
                  icon: 'bookmark' as const,
                  priority: 2,
                  run: () => save(true),
                },
              ]
            : []),
          {
            id: 'track',
            label: t(paused ? 'kvResume' : 'kvPause'),
            short: t(paused ? 'kvResume' : 'kvPause'),
            icon: paused ? 'play' : 'pause',
            priority: 3,
            busy: pending,
            run: () =>
              change(
                { action: 'track', prompts: ids, tracked: paused },
                (count) => t(paused ? 'kvResumed' : 'kvPausedNow', { count }),
                close,
              ),
          },
          ...(page.canManage
            ? [
                {
                  id: 'delete',
                  label: t('kvDelete'),
                  short: t('kvDelete'),
                  icon: 'trash' as const,
                  priority: 4,
                  run: () => remove(true),
                },
              ]
            : []),
        ]}
      />
      {!removing && problem}
      {buying.trouble}
      {saving && <SaveQuestions rows={rows} close={() => save(false)} done={close} say={say} />}
      {removing && <DeleteQuestions ids={ids} close={() => remove(false)} done={close} say={say} />}
    </>
  )
}
