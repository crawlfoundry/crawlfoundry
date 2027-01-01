import { useSyncExternalStore } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { z } from 'zod'
import {
  AnalysisPreview,
  type AnalysisRun,
  AnalysisStatus,
  ReviewedStatements,
  Statement,
  StatementArea,
  Statements,
  type AddStatement,
  type PageGroup,
  type ReviewStatements,
  type StatementKey,
  type StatementQuery,
} from '@crawlfoundry/contracts/website-knowledge'
import { read, RequestError } from './api.ts'
import { useCompanyRoute } from './company-profile-api.ts'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'
import { bulks, confirmations, inParts, partSize, type Bulk } from './knowledge-confirm.ts'

export const areas = StatementArea.options
export const keyOf = ({ id, field }: Pick<StatementKey, 'id' | 'field'>) => id + (field ?? '')
export type Decision = z.input<typeof ReviewStatements>['items'][number]
export type State = Statement['state']
export type Listed = z.infer<typeof Statements>
export type Board = Pick<Listed, 'counts' | 'items'>

export const countOf = (counts: Listed['counts'], state: State, area?: StatementArea) =>
  counts.reduce((n, row) => (row.state === state && (!area || row.area === area) ? n + row.count : n), 0)
// The page shows a few of each area and the pane all of them.
export const shownRows = 6
const perArea = 20
export const perPage = 50

export const conflict = (error: unknown) => error instanceof RequestError && error.code === 'conflict'

export function useKnowledgeRoute() {
  const { site } = usePage()
  const cache = useQueryClient()
  const send = useCompanyRoute()
  const post = <T>(path: string, body: unknown, schema: z.ZodType<T>, signal?: AbortSignal) =>
    read(send(path, { method: 'POST', body, ...(signal && { signal }) }), schema)
  return {
    refresh: () => cache.invalidateQueries({ queryKey: ['feature'] }),
    list: async (query: z.input<typeof StatementQuery>, signal?: AbortSignal) => {
      const found = await post('/statements', query, Statements, signal)
      if (found.workspaceId !== site.workspaceId) throw new RequestError('proxy')
      return found
    },
    add: (body: z.input<typeof AddStatement>) => post('/statements/add', body, Statement),
    review: (items: Decision[]) => post('/statements/review', { items }, ReviewedStatements),
    preview: (body: { language: 'de' | 'en' } & Reach, signal: AbortSignal) =>
      post('/website/preview', body, AnalysisPreview, signal),
    start: (previewId: string, maximumCents: number) =>
      post('/website/start', { previewId, maximumCents, confirmed: true }, AnalysisStatus),
    status: (signal: AbortSignal) => post('/website/status', {}, AnalysisStatus, signal),
    cancel: (id: string) => post('/website/cancel', { id }, AnalysisStatus),
  }
}

// The first hundred are nearly always all of them. Where they are not, an area with many
// entries must not hide the others, so each area that comes up short is read on its own.
export function useBoard() {
  const { list } = useKnowledgeRoute()
  return useSiteQuery(['statements', { part: 'board' }], async (signal): Promise<Board> => {
    const { counts, items } = await list({ limit: 100 }, signal)
    const short = areas.flatMap((area) =>
      (['proposed', 'confirmed'] as const).flatMap((state) => {
        const have = items.filter((row) => row.area === area && row.state === state).length
        return have < Math.min(perArea, countOf(counts, state, area)) ? [{ area, state }] : []
      }),
    )
    const more = await Promise.all(short.map((part) => list({ ...part, limit: perArea }, signal)))
    const all = new Map(
      [items, ...more.map((page) => page.items)].flat().map((row) => [keyOf(row), row]),
    )
    return { counts, items: [...all.values()] }
  })
}

export function useListing(state: State, page: number, area?: StatementArea) {
  const { list } = useKnowledgeRoute()
  return useSiteQuery(['statements', 'listing', area, state, { part: 'page', page }], (signal) =>
    list({ ...(area && { area }), state, limit: perPage, offset: (page - 1) * perPage }, signal),
  )
}

export const reading = (run: AnalysisRun | null | undefined) =>
  !!run && ['queued', 'running', 'cancelling'].includes(run.state)
export function useAnalysis() {
  const { status } = useKnowledgeRoute()
  return useSiteQuery(['website-analysis'], status, true, ({ run }) => reading(run))
}

// Which pages are read. Without a number the server takes a hundred.
export type Reach = { groups?: PageGroup[]; pages?: number }
// A price holds for a few minutes. The one before stays on screen until the next is there.
export function useOffer(reach: Reach, enabled: boolean) {
  const { locale } = usePage()
  const { preview } = useKnowledgeRoute()
  // The server uses this only when neither pages nor market have a language.
  const fallback = locale === 'de' ? 'de' : 'en'
  return useSiteQuery(
    ['website-offer', fallback, { part: 'reach', ...reach }],
    (signal) => preview({ language: fallback, ...reach }, signal),
    enabled,
  )
}

const nothing: Bulk = { state: 'running', total: 0, done: 0, changed: 0, choice: 0, managers: 0 }
export function useBulk(canManage: boolean) {
  const { site } = usePage()
  const { list, review, refresh } = useKnowledgeRoute()
  const id = site.workspaceId
  const bulk = useSyncExternalStore(bulks.subscribe, () => bulks.get(id))
  const step = (change: Partial<Bulk>) => bulks.set(id, { ...(bulks.get(id) ?? nothing), ...change })
  // Only what is open at the time of the click. What an analysis adds later was never seen.
  async function confirm(area?: StatementArea) {
    const rows = new Map<string, Statement>()
    for (let offset = 0, total = 1; offset < total; offset += partSize) {
      const page = await list({ ...(area && { area }), state: 'proposed', limit: partSize, offset })
      total = page.total
      for (const row of page.items) rows.set(keyOf(row), row)
    }
    const { items, choice, managers } = confirmations([...rows.values()], canManage)
    step({ total: items.length, choice, managers })
    let done = 0
    const changed = await inParts(items, review, conflict, (count) => {
      done += count
      step({ done })
    })
    step({ state: 'done', changed })
  }
  return {
    bulk,
    dismiss: () => bulks.set(id, undefined),
    run: (area?: StatementArea) => {
      if (bulks.get(id)?.state === 'running') return
      bulks.set(id, nothing)
      confirm(area)
        .catch(() => step({ state: 'stopped' }))
        .then(refresh)
        .catch(() => undefined)
    },
  }
}
