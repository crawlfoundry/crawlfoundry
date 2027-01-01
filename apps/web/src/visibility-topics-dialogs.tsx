import { useEffect, useState, type ReactNode } from 'react'
import {
  Button,
  Check,
  ChoiceRows,
  Dialog,
  Field,
  Loading,
  Notice,
  Pager,
  Segments,
  SuggestField,
} from '@crawlfoundry/ui'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import { promptLimit, Topic } from '@crawlfoundry/contracts/visibility'
import type { MeasuredQuestion, MeasuredTopics } from '@crawlfoundry/contracts/visibility-measured'
import { topicMoveLimit, type TopicUndo } from '@crawlfoundry/contracts/visibility-export'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { useCommand } from './feature-state.tsx'
import { pagerText } from './overview-pager.ts'
import { Paged } from './paged.tsx'
import { useQuestions } from './visibility-measured.ts'
import { sameTopic, useReload } from './visibility-topics-query.ts'
import './closure.css'

export type Note = {
  text: string
  undo?: TopicUndo | null
  // Topics whose mark goes back.
  marks?: { topics: string[]; important: boolean }
}

// What just happened, with the way back while the server can go it.
export function TopicNote({
  note,
  pending,
  undo,
  say,
}: {
  note: Note
  pending: boolean
  undo: () => void
  say: (note: Note | undefined) => void
}) {
  const { t } = usePage()
  useEffect(() => {
    const timer = setTimeout(() => say(undefined), 15000)
    return () => clearTimeout(timer)
  }, [note, say])
  return (
    <div className="closure-toast" role="status">
      <span>{note.text}</span>
      {(note.undo ?? note.marks) && (
        <span className="closure-toast-links">
          <Button variant="link" disabled={pending} onClick={undo}>
            {t('ktUndo')}
          </Button>
        </span>
      )}
      <Button
        variant="ghost"
        icon="close"
        className="icon-only"
        aria-label={t('close')}
        title={t('close')}
        onClick={() => say(undefined)}
      />
    </div>
  )
}

// One name stays, and what that changes stands here before.
export function JoinTopics({
  topics,
  pending,
  problem,
  join,
  close,
}: {
  topics: { topic: string; questions: number }[]
  pending: boolean
  problem: ReactNode
  join: (to: string) => void
  close: () => void
}) {
  const { t } = usePage()
  const largest = topics.reduce((best, row) => (row.questions > best.questions ? row : best))
  const [name, choose] = useState(largest.topic)
  const all = topics.reduce((sum, row) => sum + row.questions, 0)
  const moved = all - (topics.find((row) => row.topic === name)?.questions ?? 0)
  return (
    <Dialog
      title={t('ktJoinTitle', { count: topics.length })}
      closeLabel={t('close')}
      close={() => {
        if (!pending) close()
      }}
    >
      <div className="stack">
        <Paged items={topics} most={7} at={topics.indexOf(largest)}>
          {(shown) => (
            <ChoiceRows
              legend={t('ktJoinName')}
              value={name}
              change={choose}
              disabled={pending}
              options={shown.map((row) => ({
                value: row.topic,
                title: row.topic,
                fact: t('ktQuestions', { count: row.questions }),
              }))}
            />
          )}
        </Paged>
        {/* Every text takes its room, so another choice never moves the window. */}
        <div className="kt-same">
          {topics.map(({ topic }) => (
            <p
              key={topic}
              className={topic === name ? undefined : 'kt-away'}
              aria-hidden={topic !== name}
            >
              {t('ktJoinText', { count: all, name: topic })}{' '}
              {moved > topicMoveLimit ? t('ktJoinFinal', { limit: topicMoveLimit }) : t('ktJoinBack')}
            </p>
          ))}
        </div>
        {problem}
        <div className="actions end">
          <Button disabled={pending} onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            variant="primary"
            icon={pending ? 'loading' : undefined}
            disabled={pending}
            onClick={() => join(name)}
          >
            {t('ktJoin')}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

// The server hands out ten questions at once, the window shows them in two halves.
const loaded = 10
const rows = loaded / 2
export function AssignQuestions({
  names,
  close,
  done,
}: {
  names: MeasuredTopics['names']
  close: () => void
  done: (note: Note) => void
}) {
  const { t, locale, client } = usePage()
  const reload = useReload()
  const { run, pending, problem } = useCommand('assign')
  const [view, look] = useState<'without' | 'all'>('without')
  const [text, find] = useState('')
  const [page, turn] = useState(1)
  const [name, write] = useState('')
  const [picked, pick] = useState<ReadonlyMap<DocumentId, MeasuredQuestion>>(new Map())
  const words = text.trim()
  const list = useQuestions(
    {
      page: Math.ceil(page / 2),
      size: loaded,
      text: words,
      sort: 'text',
      descending: false,
      ...(view === 'without' && { topic: null }),
    },
    'assign',
  )
  const from = page % 2 ? 0 : rows
  const questions = (list.data?.rows ?? []).slice(from, from + rows)
  const next = Topic.safeParse(name)
  const topic = next.success
    ? (names.find((row) => sameTopic(row.topic, next.data))?.topic ?? next.data)
    : undefined
  const toggle = (some: readonly MeasuredQuestion[], on: boolean) => {
    const chosen = new Map(picked)
    for (const row of some)
      if (!on) chosen.delete(row.prompt)
      else if (chosen.size < promptLimit) chosen.set(row.prompt, row)
    pick(chosen)
  }
  const send = () => {
    if (!topic || !picked.size) return
    const chosen = [...picked.values()]
    run(
      () => client.assignTopic({ prompts: chosen.map((row) => row.prompt), topic }),
      ({ done: moved }) => {
        // What each question had before goes back with one click.
        const former = new Map<string | null, DocumentId[]>()
        for (const row of chosen)
          if (moved.includes(row.prompt) && !sameTopic(row.topic, topic))
            former.set(row.topic, [...(former.get(row.topic) ?? []), row.prompt])
        const lost = chosen.length - moved.length
        reload()
        done({
          text: [
            ...(moved.length ? [t('ktMoved', { count: moved.length, name: topic })] : []),
            ...(lost ? [t('ktAssignRefused', { count: lost })] : []),
          ].join(' '),
          undo: former.size
            ? { from: topic, back: [...former].map(([before, prompts]) => ({ topic: before, prompts })) }
            : null,
        })
      },
    )
  }
  const every = !!questions.length && questions.every((row) => picked.has(row.prompt))
  return (
    <Dialog
      title={t('ktAssignTitle')}
      closeLabel={t('close')}
      close={() => {
        if (!pending) close()
      }}
    >
      <form
        className="kt-dialog"
        onSubmit={(event) => {
          event.preventDefault()
          if (!pending) send()
        }}
      >
        <div className="kt-assign-head">
          <strong>{t('ktTopic')}</strong>
          <SuggestField
            label={t('ktAssignName')}
            value={name}
            change={write}
            pick={write}
            icon="tag"
            disabled={pending}
            suggestions={names
              .filter((row) => row.topic.toLowerCase().includes(name.trim().toLowerCase()))
              .slice(0, 6)
              .map((row) => ({
                id: row.topic,
                label: row.topic,
                detail: t('ktQuestions', { count: row.questions }),
              }))}
          />
          <strong>{t('kvTabQuestions')}</strong>
          <div className="feature-row split">
            <Segments
              label={t('ktAssignShow')}
              value={view}
              options={[
                { value: 'without', label: t('ktWithout') },
                { value: 'all', label: t('ktAssignAll') },
              ]}
              change={(value) => {
                look(value)
                turn(1)
              }}
            />
            <Field
              label={t('ktAssignFind')}
              value={text}
              maxLength={200}
              change={(value) => {
                find(value)
                turn(1)
              }}
            />
          </div>
        </div>
        <div className="kt-pick" aria-busy={list.isFetching}>
          {list.isError ? (
            <LoadProblem query={list} />
          ) : !list.data ? (
            <Loading label={t('loading')} />
          ) : !questions.length ? (
            <Notice
              icon="check"
              title={t(view === 'without' && !words ? 'ktAssignDone' : 'ktAssignNone')}
            />
          ) : (
            <>
              <Check
                label={t('ktAssignEvery')}
                checked={every}
                disabled={pending}
                change={(on) => toggle(questions, on)}
              />
              {questions.map((row) => (
                <Check
                  key={row.prompt}
                  label={row.question}
                  note={row.topic ?? t('ktWithout')}
                  checked={picked.has(row.prompt)}
                  disabled={pending || (!picked.has(row.prompt) && picked.size >= promptLimit)}
                  change={(on) => toggle([row], on)}
                />
              ))}
              {list.data.total > rows && (
                <Pager
                  compact
                  page={page}
                  pageSize={rows}
                  total={list.data.total}
                  text={pagerText(t, locale)}
                  change={(next) => turn(next.page)}
                />
              )}
            </>
          )}
        </div>
        {problem}
        <div className="kt-dialog-foot">
          <span className="sub" aria-live="polite">
            {t('ktSelected', { count: picked.size })}
          </span>
          <Button disabled={pending} onClick={close}>
            {t('cancel')}
          </Button>
          <Button
            type="submit"
            variant="primary"
            icon={pending ? 'loading' : undefined}
            disabled={pending || !topic || !picked.size}
          >
            {t('ktAssignGo')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
