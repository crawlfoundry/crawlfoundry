import { useState } from 'react'
import {
  Button,
  CardEmpty,
  EmptyState,
  FillBar,
  GhostChart,
  GhostGrid,
  GhostTable,
  Loading,
  Panel,
  Select,
  SelectionBar,
  TimeChart,
} from '@crawlfoundry/ui'
import type { TopicFigures, VoiceCourse } from '@crawlfoundry/contracts/visibility-export'
import { formatDay } from './analytics-labels.ts'
import { shownOrigins, useRivalStep } from './citations-parts.tsx'
import { usePage } from './context.ts'
import { useLocked } from './empty-state-owner.tsx'
import { ResultPanel, useCommand } from './feature-state.tsx'
import { Delta } from './overview-ai-parts.tsx'
import { Spellings, type SpellingTab } from './visibility-spellings.tsx'
import { AssignQuestions, JoinTopics, TopicNote, type Note } from './visibility-topics-dialogs.tsx'
import {
  sameTopic,
  useMarks,
  useReload,
  useTopicFigures,
  useVoice,
  type Chosen,
} from './visibility-topics-query.ts'
import { TopicTable } from './visibility-topics-table.tsx'
import './visibility-topics.css'

export function Topics({
  spelling,
  spell,
}: {
  spelling: SpellingTab | undefined
  spell: (tab: SpellingTab | undefined) => void
}) {
  const query = useTopicFigures()
  return (
    <ResultPanel query={query}>
      {(data) => <Report data={data} spelling={spelling} spell={spell} />}
    </ResultPanel>
  )
}

function Report({
  data,
  spelling,
  spell,
}: {
  data: TopicFigures
  spelling: SpellingTab | undefined
  spell: (tab: SpellingTab | undefined) => void
}) {
  const { t, locale, path, search, go, client, site } = usePage()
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
  // A topic of an old address that is gone falls back to all of them.
  const wanted = search.kiWithout ? null : search.kiTopic
  const chosen = data.topics.find((row) => sameTopic(row.topic, wanted))?.topic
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
  const time = data.asOf && {
    time: new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: data.zone,
    }).format(data.asOf),
  }
  return (
    <>
      {data.names.length ? (
        <>
          <Cards data={data} chosen={chosen} show={show} spell={() => spell('rivals')} />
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
          />
          <p className="sub kt-stand">
            {time && t('ktStand', time) + ' '}
            {t('ktStandNote')}
          </p>
        </>
      ) : (
        <NoTopics start={() => assign(true)} />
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
      {spelling && (
        <Spellings
          tab={spelling}
          change={spell}
          data={data}
          close={() => spell(undefined)}
          done={(text) => {
            spell(undefined)
            say({ text })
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

// The two cards keep their size with every topic, origin and number of brands.
function Cards({
  data,
  chosen,
  show,
  spell,
}: {
  data: TopicFigures
  chosen: Chosen
  show: (topic: Chosen) => void
  spell: () => void
}) {
  const { t, path, search, go } = usePage()
  const step = useRivalStep(data)
  const voice = useVoice(chosen, !data.reason)
  const origins = shownOrigins(data)
  const name = chosen === undefined ? t('ktAll') : (chosen ?? t('ktWithout'))
  const pickers = (
    <div className="kt-pickers">
      {origins.length > 1 && data.origin && (
        <Select
          label={t('ktOrigin')}
          value={data.origin}
          options={origins.map((origin) => ({ value: origin, label: t(`ktFrom_${origin}`) }))}
          change={(ztOrigin) => go(path, { ...search, ztOrigin }, true)}
        />
      )}
      <Select
        label={t('ktTopic')}
        value={chosen === undefined ? 'all' : chosen === null ? 'without' : 'topic:' + chosen}
        options={[
          { value: 'all', label: t('ktAll') },
          ...data.topics.map(({ topic }) =>
            topic === null
              ? { value: 'without', label: t('ktWithout') }
              : { value: 'topic:' + topic, label: topic },
          ),
        ]}
        change={(value) =>
          show(value === 'all' ? undefined : value === 'without' ? null : value.slice(6))
        }
      />
    </div>
  )
  if (step.kind)
    return (
      <Panel className="kt-card" title={t('ktVoice')}>
        <CardEmpty
          shape="line"
          text={
            step.kind === 'adopt'
              ? t('ztAdopt', { count: step.domains.length })
              : t(step.kind === 'module' ? 'ztNoModule' : 'ztNoRival')
          }
          note={
            step.kind === 'adopt'
              ? step.domains.join(', ')
              : t(step.kind === 'module' ? 'ztNoModuleNote' : 'ztNoRivalNote')
          }
          action={step.action}
        />
        {step.problem}
        {step.dialog}
      </Panel>
    )
  return (
    <div className="kt-cards">
      <Panel className="kt-card" title={t('ktVoice')} tools={pickers}>
        <ResultPanel query={voice}>{(course) => <Course course={course} />}</ResultPanel>
      </Panel>
      <Panel
        className="kt-card kt-now-card"
        title={t('ktNow')}
        tools={
          <span className="sub kt-chosen" title={name}>
            <bdi>{name}</bdi>
          </span>
        }
      >
        {voice.data ? (
          <Now course={voice.data} spell={spell} />
        ) : (
          !voice.isError && <Loading label={t('loading')} />
        )}
      </Panel>
      {step.dialog}
    </div>
  )
}

const brandName = (row: VoiceCourse['share']['brands'][number]) => row.brand ?? row.domain

function Course({ course }: { course: VoiceCourse }) {
  const { t, locale } = usePage()
  const { points, share } = course
  // The own brand first. Its place gives every brand its colour, whatever topic is shown.
  const [own, ...rivals] = share.brands
  const line = (row: typeof own) => ({
    label: row ? brandName(row) : '',
    points: points.map((point) => ({
      date: point.from,
      value: point.brands.find((brand) => brand.domain === row?.domain)?.share ?? null,
    })),
  })
  const heard = share.brands.some((row) => row.mentioned)
  if (points.length < 2 || !heard)
    return (
      <CardEmpty
        shape="line"
        text={t(!points.length ? 'ktNoAnswers' : !heard ? 'ktNoShare' : 'ktOneRun')}
      />
    )
  return (
    <div className="kt-course">
      <TimeChart
        title={t('ktVoice')}
        source="ai"
        height={250}
        legend={false}
        series={line(own)}
        others={rivals.map(line)}
        display={(value) => (value / 100).toLocaleString(locale, { style: 'percent' })}
        tick={(day) => formatDay(day, locale, false)}
        date={(day) => formatDay(day, locale)}
      />
    </div>
  )
}

function Now({ course, spell }: { course: VoiceCourse; spell: () => void }) {
  const { t, locale, site } = usePage()
  const { brands } = course.share
  const top = Math.max(1, ...brands.map((row) => row.share ?? 0))
  const rows = brands
    .map((row, at) => ({ ...row, at, own: at === 0 }))
    .sort((a, b) => (b.share ?? -1) - (a.share ?? -1) || a.at - b.at)
  return (
    <ul className="kt-now">
      {rows.map((row) => (
        <li key={row.domain} className={'kt-tone-' + row.at + (row.own ? ' own' : '')}>
          <i aria-hidden="true" />
          <span className="kt-brand" title={row.domain}>
            <bdi>{brandName(row)}</bdi>
          </span>
          {row.mentioned === null ? (
            site.canStart ? (
              <Button variant="link" onClick={spell}>
                {t('ktNoName')}
              </Button>
            ) : (
              <span className="sub">–</span>
            )
          ) : (
            <>
              <strong>
                {row.share === null
                  ? '–'
                  : (row.share / 100).toLocaleString(locale, { style: 'percent' })}
              </strong>
              <span className="kt-move">
                <Delta
                  value={course.moves.find((move) => move.domain === row.domain)?.points ?? null}
                  unit={t('ovaPointsShort')}
                  title={t('ktChange')}
                  flat={!row.own}
                />
              </span>
            </>
          )}
          <FillBar ratio={(row.share ?? 0) / top} />
        </li>
      ))}
    </ul>
  )
}

function NoTopics({ start }: { start: () => void }) {
  const { t, site } = usePage()
  const lock = useLocked(!site.canStart)
  return (
    <EmptyState
      state={site.canStart ? 'start' : 'locked'}
      backdrop={
        <>
          <GhostGrid columns="1.95fr 1fr">
            <GhostChart label={t('ktVoice')} />
            <GhostTable label={t('ktNow')} columns={['', '']} rows={5} />
          </GhostGrid>
          <GhostTable
            label={t('ktTopics')}
            columns={[t('ktTopic'), t('ktWeight'), t('ktSearches'), t('ktVoice')]}
            rows={5}
          />
        </>
      }
      title={t('ktEmpty')}
      ask={lock.ask}
      action={
        site.canStart ? (
          <Button variant="primary" icon="tag" onClick={start}>
            {t('ktAssign')}
          </Button>
        ) : undefined
      }
    />
  )
}
