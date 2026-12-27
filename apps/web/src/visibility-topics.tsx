import { useState } from 'react'
import { Button, CardEmpty, EmptyState, Panel, Select, SelectionBar } from '@crawlfoundry/ui'
import type { MeasuredTopics } from '@crawlfoundry/contracts/visibility-measured'
import type { Measurements } from '@crawlfoundry/contracts/visibility-summary'
import { usePage } from './context.ts'
import { useLocked } from './empty-state-owner.tsx'
import { ResultPanel, useCommand } from './feature-state.tsx'
import { BrandCourse } from './visibility-course.tsx'
import { brandOf, byShare } from './visibility-figures.ts'
import { useTopics } from './visibility-measured.ts'
import { Meters } from './visibility-parts.tsx'
import { Backdrop } from './visibility-backdrop.tsx'
import { AssignQuestions, JoinTopics, TopicNote, type Note } from './visibility-topics-dialogs.tsx'
import { sameTopic, useMarks, useReload, type Chosen } from './visibility-topics-query.ts'
import { TopicTable } from './visibility-topics-table.tsx'
import './visibility-topics.css'

type Props = {
  measured: Measurements
  // Names and spellings, beside the brands that have none.
  spell: () => void
  add: () => void
}

// How often the own brand is named for each topic, and who leads there.
export function Topics(props: Props) {
  const { search } = usePage()
  const query = useTopics(
    search.kiWithout ? { topic: null } : search.kiTopic ? { topic: search.kiTopic } : {},
  )
  return <ResultPanel query={query}>{(data) => <Report {...props} data={data} />}</ResultPanel>
}

function Report({ data, measured, spell, add }: Props & { data: MeasuredTopics }) {
  const { t, path, search, go, client, site } = usePage()
  const { run, pending, problem, clear } = useCommand('topics')
  const reload = useReload()
  const [picked, pick] = useState<ReadonlySet<string>>(new Set())
  const [naming, rename] = useState<string>()
  const [joining, join] = useState(false)
  const [assigning, assign] = useState(false)
  const [note, say] = useState<Note>()
  const marks = useMarks(data.names, ({ important, back }, changed) => {
    if (back) say({ text: t('ktMarkUndone') })
    else if (changed.length)
      say({
        text: t(important ? 'ktMarked' : 'ktUnmarked', {
          count: changed.length,
          name: changed[0] ?? '',
        }),
        marks: { topics: changed, important: !important },
      })
  })
  // Without a choice, or when it is gone, the first topic is shown.
  const wanted = search.kiWithout ? null : search.kiTopic
  const chosen = data.topics.find((row) => sameTopic(row.topic, wanted))?.topic ?? data.chosen?.topic
  const show = (topic: Chosen) =>
    go(
      path,
      { ...search, kiTopic: topic ?? undefined, kiWithout: topic === null ? 'topic' : undefined },
      true,
    )
  const selected = data.topics.flatMap(({ topic }) =>
    topic !== null && picked.has(topic) ? [topic] : [],
  )
  const marked = selected.every((topic) => marks.of(topic))
  const questionsOf = (topics: readonly string[]) =>
    data.names
      .filter((row) => topics.some((topic) => sameTopic(topic, row.topic)))
      .reduce((sum, row) => sum + row.questions, 0)
  const move = (topics: string[], to: string | null) =>
    run(
      () => client.moveTopics({ topics, to }),
      ({ questions, merged, undo }) => {
        pick(new Set())
        rename(undefined)
        join(false)
        if (chosen && topics.some((topic) => sameTopic(topic, chosen))) show(to ?? undefined)
        reload()
        say({
          text:
            to === null
              ? t('ktTakenOff', { count: questions })
              : merged
                ? t('ktMoved', { count: questionsOf([...topics, to]), name: to })
                : t('ktRenamed', { name: to }),
          undo,
        })
      },
    )
  const undo = () => {
    if (note?.marks) marks.set({ ...note.marks, back: true })
    else if (note?.undo) takeBack(note.undo)
  }
  const takeBack = (change: NonNullable<Note['undo']>) =>
    run(
      () => client.undoTopics(change),
      ({ questions }) => {
        const [first, ...more] = change.back
        if (first?.topic && !more.length && sameTopic(chosen, change.from)) show(first.topic)
        reload()
        say({ text: t('ktUndone', { count: questions }) })
      },
    )
  return (
    <>
      {data.names.length ? (
        <>
          <Cards data={data} measured={measured} chosen={chosen} show={show} spell={spell} />
          <TopicTable
            data={data}
            chosen={chosen}
            show={show}
            picked={picked}
            pick={pick}
            naming={naming}
            rename={(topic) => {
              clear()
              rename(topic)
            }}
            save={(from, to) => move([from], to)}
            questionsOf={questionsOf}
            pending={pending}
            problem={joining ? null : (problem ?? marks.problem)}
            marks={marks}
            assign={() => assign(true)}
            names={measured.names}
          />
        </>
      ) : (
        <NoTopics many={measured.points.at(-1)?.questions ?? 0} start={() => assign(true)} add={add} />
      )}
      {!!selected.length && (
        <SelectionBar
          label={t('ktSelection')}
          count={t('ktSelected', { count: selected.length })}
          moreLabel={t('ktMore')}
          closeLabel={t('close')}
          close={() => pick(new Set())}
          actions={[
            {
              id: 'join',
              label: t('ktJoin'),
              short: t('ktJoin'),
              icon: 'layers',
              priority: 1,
              disabled: selected.length < 2,
              run: () => {
                clear()
                join(true)
              },
            },
            {
              id: 'mark',
              label: t(marked ? 'ktUnmark' : 'ktMark'),
              short: t(marked ? 'ktUnmark' : 'ktMarkShort'),
              icon: 'star',
              priority: 2,
              run: () => {
                clear()
                pick(new Set())
                marks.set({ topics: selected, important: !marked })
              },
            },
            {
              id: 'rename',
              label: t('ktRename'),
              short: t('ktRename'),
              icon: 'edit',
              priority: 4,
              disabled: selected.length > 1,
              run: () => {
                clear()
                pick(new Set())
                rename(selected[0])
              },
            },
            {
              id: 'remove',
              label: t('ktRemove'),
              short: t('ktRemove'),
              icon: 'unwatch',
              priority: 3,
              busy: pending,
              run: () => move(selected, null),
            },
          ]}
        />
      )}
      {joining && selected.length > 1 && (
        <JoinTopics
          topics={selected.map((topic) => ({ topic, questions: questionsOf([topic]) }))}
          pending={pending}
          problem={problem}
          join={(to) => move(selected, to)}
          close={() => join(false)}
        />
      )}
      {assigning && site.canStart && (
        <AssignQuestions
          names={data.names}
          close={() => assign(false)}
          done={(next) => {
            assign(false)
            say(next)
          }}
        />
      )}
      {note && (
        <TopicNote
          note={note}
          raised={!!selected.length}
          pending={pending || marks.pending}
          undo={undo}
          say={say}
        />
      )}
    </>
  )
}

// The two cards keep their size with every topic and number of brands.
function Cards({
  data,
  measured,
  chosen,
  show,
  spell,
}: {
  data: MeasuredTopics
  measured: Measurements
  chosen: Chosen
  show: (topic: Chosen) => void
  spell: () => void
}) {
  const { t } = usePage()
  const { chosen: course } = data
  const { names } = measured
  // A topic may be younger than the measurements.
  const asked = course?.points.filter((point) => point.answers).length ?? 0
  return (
    <div className="kv-row trail">
      <Panel
        className="kv-card"
        title={t('kvCourse')}
        tools={
          <Select
            label={t('ktTopic')}
            value={chosen === null ? 'without' : 'topic:' + (chosen ?? '')}
            options={data.topics.map(({ topic }) =>
              topic === null
                ? { value: 'without', label: t('ktWithout') }
                : { value: 'topic:' + topic, label: topic },
            )}
            change={(value) => show(value === 'without' ? null : value.slice(6))}
          />
        }
      >
        {course && asked > 1 ? (
          <BrandCourse
            title={t('kvCourseTitle')}
            names={names}
            points={course.points}
            brands={course.brands}
          />
        ) : (
          <CardEmpty shape="line" text={t(asked ? 'ktOneRun' : 'kvNoTopicAnswers')} />
        )}
      </Panel>
      <Panel
        className="kv-card"
        title={t('kvNow')}
        tools={
          names.some((row) => !row.name) && (
            <Button variant="link" onClick={spell}>
              {t('kvAddNames')}
            </Button>
          )
        }
      >
        {course?.brands.length ? (
          <Meters
            label={t('kvBrands')}
            rows={byShare(course.brands)
              .slice(0, 6)
              .map((row) => {
                const { name, look, known } = brandOf(names, row.domain, row.own)
                return {
                  ...{ id: row.domain, look, own: row.own },
                  name: row.own ? <strong>{name}</strong> : <bdi>{name}</bdi>,
                  percent: known || row.own ? row.mentionedPercent : null,
                  change: row.change,
                  tip: {
                    title: name,
                    rows: [{ name: t('kvAnswers'), value: String(row.mentioned) }],
                    note: known || row.own ? undefined : t('kvNoName'),
                  },
                }
              })}
          />
        ) : (
          <CardEmpty text={t('kvNoTopicAnswers')} />
        )}
      </Panel>
    </div>
  )
}

// One question is no topic yet. From the second one on, grouping shows where the brand is missing.
function NoTopics({ many, start, add }: { many: number; start: () => void; add: () => void }) {
  const { t, site } = usePage()
  const lock = useLocked(!site.canStart)
  const single = many < 2
  return (
    <EmptyState
      state={site.canStart ? 'start' : 'locked'}
      backdrop={<Backdrop tab="topics" />}
      title={t('kvNoTopics')}
      note={site.canStart ? t(single ? 'kvTopicsFromTwo' : 'kvNoTopicsNote') : undefined}
      ask={lock.ask}
      action={
        site.canStart ? (
          <Button
            variant="primary"
            icon={single ? 'plus' : 'tag'}
            onClick={() => (single ? add() : start())}
          >
            {t(single ? 'kvAddQuestion' : 'ktAssign')}
          </Button>
        ) : undefined
      }
    />
  )
}
