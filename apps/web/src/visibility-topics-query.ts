import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { TopicFigures } from '@crawlfoundry/contracts/visibility-export'
import { RequestError } from './api.ts'
import { answerPeriod } from './citations-data.ts'
import { usePage } from './context.ts'
import { useCommand, useSiteQuery } from './feature-state.tsx'

// Undefined counts all topics, null the questions without one.
export type Chosen = string | null | undefined
export const sameTopic = (a: Chosen, b: Chosen) =>
  a === b || (!!a && !!b && a.toLowerCase() === b.toLowerCase())

// Days for one month, weeks for a year, then months. More points would only be noise.
const interval = (days: number) => (days <= 31 ? 'day' : days <= 365 ? 'week' : 'month')

function useScope() {
  const { search, site } = usePage()
  const period = answerPeriod(search.zeit)
  const own = <T extends { workspaceId: WorkspaceId }>(data: T) => {
    if (data.workspaceId !== site.workspaceId) throw new RequestError('proxy')
    return data
  }
  return {
    own,
    query: {
      period,
      interval: interval('days' in period ? period.days : 90),
      ...(search.ztOrigin && { origin: search.ztOrigin }),
    } as const,
  }
}

// Another period or origin keeps the figures until the new ones arrive.
export function useTopicFigures() {
  const { client } = usePage()
  const { query, own } = useScope()
  return useSiteQuery(
    ['visibility-topics', { ...query, part: 'topics' }],
    async (signal) => own(await client.topicFigures(query, signal)),
    true,
    (data) => data.counting || data.waiting > 0,
  )
}

// The share of every brand for one topic.
export function useVoice(topic: Chosen, enabled: boolean) {
  const { client } = usePage()
  const { query, own } = useScope()
  return useSiteQuery(
    ['visibility-voice', { ...query, topic, part: 'voice' }],
    async (signal) =>
      own(await client.voiceCourse({ ...query, ...(topic !== undefined && { topic }) }, signal)),
    enabled,
    (data) => data.waiting > 0,
  )
}

export function useSpellings() {
  const { client } = usePage()
  const { own } = useScope()
  const brand = useSiteQuery(['visibility-brand'], async (signal) => own(await client.ownBrand(signal)))
  const rivals = useSiteQuery(['visibility-rival-names'], async (signal) =>
    own(await client.rivalNames(signal)),
  )
  return { brand, rivals }
}

// Topics and spellings change no revision of the website, so its open figures are read again.
export function useReload() {
  const { site, generation } = usePage()
  const queries = useQueryClient()
  return (then?: () => void) => {
    queries
      .invalidateQueries({ queryKey: ['feature', generation, site.workspaceId] })
      .then(then, () => undefined)
  }
}

type Marks = ReadonlyMap<string, boolean>
const none: Marks = new Map()
type Marking = { topics: string[]; important: boolean; back?: boolean }

// The marks of the topics. One shows at once, and several clicks in a row are sent one after another.
export function useMarks(
  names: TopicFigures['names'],
  done: (change: Marking, changed: string[]) => void,
) {
  const { client, search } = usePage()
  const { run, pending, problem, clear } = useCommand('topic-marks')
  const reload = useReload()
  const [wishes, wish] = useState(none)
  // Sorted or filtered by the marks, a row keeps its place until the order or the filter is chosen again.
  const view = [search.kiSort, search.direction, search.kiMark].join()
  const [held, hold] = useState({ view, marks: none })
  if (held.view !== view) hold({ view, marks: none })
  const waiting = useRef<Marking[]>([])
  const turn = useRef(0)
  const of = (topic: string) =>
    wishes.get(topic) ?? names.some((row) => row.important && sameTopic(row.topic, topic))
  const next = () => {
    const change = waiting.current.shift()
    if (!change) return
    const { topics, important } = change
    const send = () =>
      client.markTopics({ topics, important }).catch((failure: unknown) => {
        waiting.current = []
        wish(none)
        throw failure
      })
    run(send, ({ changed }) => {
      done(change, changed)
      if (waiting.current.length) {
        next()
        return
      }
      // The own marks stay until the figures bring them, unless there was another click since.
      const now = turn.current
      reload(() => {
        if (turn.current === now) wish(none)
      })
    })
  }
  return {
    of,
    placed: (topic: string) => held.marks.get(topic) ?? of(topic),
    set: (change: Marking) => {
      const { topics, important } = change
      hold({
        view,
        marks: new Map([...topics.map((topic) => [topic, of(topic)] as const), ...held.marks]),
      })
      wish((now) => new Map([...now, ...topics.map((topic) => [topic, important] as const)]))
      turn.current++
      waiting.current.push(change)
      if (!pending) next()
    },
    pending,
    problem,
    clear,
  }
}
export type TopicMarks = ReturnType<typeof useMarks>
