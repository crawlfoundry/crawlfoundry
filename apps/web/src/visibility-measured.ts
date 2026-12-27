import type { DocumentId } from '@crawlfoundry/contracts/documents'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { VisibilityProvider } from '@crawlfoundry/contracts/visibility'
import type {
  MeasuredQuestionsQuery,
  MeasuredSourceQuery,
  MeasuredSourcesQuery,
  MeasuredTopicsQuery,
} from '@crawlfoundry/contracts/visibility-measured'
import type { VisibilitySchedulePage } from '@crawlfoundry/contracts/visibility-schedule'
import type { Measurements } from '@crawlfoundry/contracts/visibility-summary'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'

// Everything the tabs of AI visibility share: the watched questions with their runs and prices, the
// newest measurement and the assistants this website is measured with.
export type Area = {
  page: VisibilitySchedulePage
  measured: Measurements
  providers: VisibilityProvider[]
}

type Moving = { running: unknown; counting: boolean }
// Answers are on their way or are being counted, so the figures change by themselves.
export const moving = (data: Moving) => !!data.running || data.counting

export function useOwn() {
  const { site } = usePage()
  return <T extends { workspaceId: WorkspaceId }>(data: T) => {
    if (data.workspaceId !== site.workspaceId) throw new RequestError('proxy')
    return data
  }
}

export const runningRun = (page: VisibilitySchedulePage) =>
  page.runs.find((run) => run.status === 'running')

export function useSchedulePage(enabled = true) {
  const { client } = usePage()
  const own = useOwn()
  return useSiteQuery(
    ['visibility-schedule'],
    async (signal) => own(await client.visibilitySchedule(signal)),
    enabled,
    (page) => !!runningRun(page),
  )
}

export function useDefaults(enabled = true) {
  const { client } = usePage()
  return useSiteQuery(['visibility-defaults'], (signal) => client.assistantDefaults({}, signal), enabled)
}

// alone: one assistant is looked at, which needs its brands in every measurement and every change.
export function useMeasurements(alone = false) {
  const { client } = usePage()
  const own = useOwn()
  const query = alone ? ({ split: 'all', rowLimit: 100 } as const) : {}
  return useSiteQuery(
    ['visibility-measurements', { ...query, part: 'measurements' }],
    async (signal) => own(await client.measurements(query, signal)),
    true,
    moving,
  )
}

export function useQuestions(query: MeasuredQuestionsQuery, part: string, enabled = true) {
  const { client } = usePage()
  const own = useOwn()
  return useSiteQuery(
    ['visibility-questions', { ...query, part }],
    async (signal) => own(await client.measuredQuestions(query, signal)),
    enabled,
    moving,
  )
}

export function useSources(query: MeasuredSourcesQuery, part: string, enabled = true) {
  const { client } = usePage()
  const own = useOwn()
  return useSiteQuery(
    ['visibility-sources', { ...query, part }],
    async (signal) => own(await client.measuredSources(query, signal)),
    enabled,
    moving,
  )
}

export function useSource(query: MeasuredSourceQuery) {
  const { client } = usePage()
  const own = useOwn()
  return useSiteQuery(['visibility-source', JSON.stringify(query)], async (signal) => {
    const data = own(await client.measuredSource(query, signal))
    if (data.item !== query.item) throw new RequestError('proxy')
    return data
  })
}

export function useTopics(query: MeasuredTopicsQuery, enabled = true) {
  const { client } = usePage()
  const own = useOwn()
  return useSiteQuery(
    ['visibility-topics', { ...query, part: 'topics' }],
    async (signal) => own(await client.measuredTopics(query, signal)),
    enabled,
    moving,
  )
}

// One answer with its text. Nothing is read until there is one.
export function useAnswer(id: DocumentId | undefined) {
  const { client } = usePage()
  const own = useOwn()
  return useSiteQuery(
    ['visibility-answer', id ?? ''],
    async (signal) => {
      if (!id) throw new RequestError('not_found')
      return own(await client.answerDetail(id, signal))
    },
    !!id,
  )
}
