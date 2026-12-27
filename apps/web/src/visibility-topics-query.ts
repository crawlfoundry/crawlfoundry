import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { MeasuredTopics } from '@crawlfoundry/contracts/visibility-measured'
import { usePage } from './context.ts'
import { useCommand, useSiteQuery } from './feature-state.tsx'
import { useOwn } from './visibility-measured.ts'

// Null stands for the questions without a topic.
export type Chosen = string | null | undefined
export const sameTopic = (a: Chosen, b: Chosen) =>
  a === b || (!!a && !!b && a.toLowerCase() === b.toLowerCase())

export function useSpellings() {
  const { client } = usePage()
  const own = useOwn()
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
  names: MeasuredTopics['names'],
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
