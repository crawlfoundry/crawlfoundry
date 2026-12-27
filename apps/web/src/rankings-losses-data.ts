import { useMemo, useState } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  assessment,
  diagnosisTexts,
  evidenceText,
  LossPlace,
  type DiagnosisCause,
  type EvidenceFormat,
  type LossDetail,
  type LossQuery,
  type LossSort,
  type RankingLoss,
} from '@crawlfoundry/contracts/rankings'
import { CreateTask, TaskCreated } from '@crawlfoundry/contracts/task-work'
import { urlPath, type SymbolName } from '@crawlfoundry/ui'
import { actionClient } from './action-client.ts'
import { read, RequestError } from './api.ts'
import { usePage, type Search } from './context.ts'
import type { Label } from './messages.ts'
import { shortDay } from './rankings-course.tsx'
import type { Rankings } from './rankings-data.ts'
import { serpLabel } from './rankings-serp-types.ts'

// As many rows as stand beside one open loss, so both cards end on the same line.
export const lossRows = 18

// The address says "-" for descending. Without a value the largest loss stands first.
export const readSort = (value: Search['rkLossSort']): { sort: LossSort; desc: boolean } =>
  value === undefined
    ? { sort: 'loss', desc: true }
    : { sort: value.replace('-', '') as LossSort, desc: value.startsWith('-') }
export const sortAddress = (sort: string, desc: boolean) =>
  sort === 'loss' && desc ? undefined : (((desc ? '-' : '') + sort) as Search['rkLossSort'])

export function useLosses(r: Rankings, search: Search) {
  const text = search.kwText?.trim().slice(0, 180)
  const query: LossQuery = {
    period: r.period,
    filter: { ...r.filter, ...(text ? { search: text } : {}) },
    baseline: r.baseline,
    ...(search.rkLossKind ? { kind: search.rkLossKind } : {}),
    ...readSort(search.rkLossSort),
    page: search.page ?? 1,
    pageSize: lossRows,
  }
  return useQuery({
    queryKey: [...r.scope, 'losses', query],
    queryFn: ({ signal }) => r.api.losses(query, signal),
    retry: false,
    placeholderData: keepPreviousData,
  })
}

// The words name the keyword in the address, its place only stands beside words that name several.
export type Chosen = { phrase: string; at?: string | undefined }
export const placeAddress = ({ market, language, location }: LossPlace) =>
  `${market}-${language}${location ? '~' + location : ''}`
const placeOf = (at: string): LossPlace => {
  const [, market = '', language = '', location = null] = /^(..)-([^~]+)(?:~(.+))?$/.exec(at) ?? []
  return LossPlace.parse({ market, language, location })
}
export const lossAddress = (row: Pick<RankingLoss, 'phrase' | 'twin' | keyof LossPlace>) => ({
  rkLoss: row.phrase,
  rkLossAt: row.twin ? placeAddress(row) : undefined,
})
export const lossKey = (r: Rankings, chosen: Chosen | undefined) => [
  ...r.scope,
  ...['loss', r.period, r.filter, r.baseline, chosen?.phrase ?? null, chosen?.at ?? null],
]
export function useLoss(r: Rankings, chosen: Chosen | undefined) {
  return useQuery({
    queryKey: lossKey(r, chosen),
    queryFn: ({ signal }) =>
      r.api.loss(
        {
          ...{ period: r.period, filter: r.filter, baseline: r.baseline },
          phrase: chosen?.phrase ?? '',
          ...(chosen?.at && { place: placeOf(chosen.at) }),
        },
        signal,
      ),
    enabled: chosen !== undefined,
    // The pages ahead are opened in the background.
    refetchInterval: (query) => (query.state.data?.diagnosis.ahead?.state === 'running' ? 4000 : false),
    retry: false,
    placeholderData: keepPreviousData,
  })
}

export function useEvidenceFormat(): EvidenceFormat {
  const { t, locale } = usePage()
  return useMemo(
    () => ({
      day: shortDay(locale, 'long'),
      number: (value) => value.toLocaleString(locale),
      element: (type) => serpLabel(type, t),
      page: urlPath,
      rule: (rule) => t(rule),
    }),
    [locale, t],
  )
}

export const causes: Record<DiagnosisCause, readonly [Label, SymbolName]> = {
  pageFailed: ['rlCausePageFailed', 'error'],
  notIndexable: ['rlCauseNotIndexable', 'unwatch'],
  pageMissing: ['rlCausePageMissing', 'document'],
  pageChanged: ['rlCausePageChanged', 'switch'],
  wrongPage: ['rlCauseWrongPage', 'target'],
  severalPages: ['rlCauseSeveralPages', 'copy'],
  titleChanged: ['rlCauseTitleChanged', 'edit'],
  lessText: ['rlCauseLessText', 'pages'],
  fewerLinks: ['rlCauseFewerLinks', 'link'],
  newFindings: ['rlCauseNewFindings', 'bug'],
  rivalsPassed: ['rlCauseRivalsPassed', 'compare'],
  newElements: ['rlCauseNewElements', 'layers'],
  lessDemand: ['rlCauseLessDemand', 'activity'],
  wholeWebsite: ['rlCauseWholeWebsite', 'globe'],
  linksLost: ['rlCauseLinksLost', 'link'],
}

const cut = (value: string, most: number) =>
  value.length > most ? value.slice(0, most - 1) + '…' : value
// The task says what the open loss says, in the language of the person who creates it.
function useTaskText() {
  const { t, locale } = usePage()
  const format = useEvidenceFormat()
  return ({ row, diagnosis }: LossDetail): CreateTask => {
    const url = diagnosis.course?.url ?? row.url ?? row.baseline?.url
    const step = diagnosis.next && diagnosisTexts[diagnosis.next as DiagnosisCause]?.[locale].step
    const before = row.baseline?.position
    const place = (value: number | null | undefined) => (value == null ? t('rlGone') : String(value))
    return {
      from: 'free',
      task: {
        subject: 'ranking:' + row.id,
        goal: t('rlTaskGoal', { keyword: row.phrase }),
        rationale: [assessment(diagnosis, locale), step].filter(Boolean).join(' '),
        pages: url && /^https?:/.test(url) && url.length <= 1024 ? [url] : [],
        evidence: [
          {
            label: t('rlTaskMeasured'),
            value: t('rlTaskMeasuredValue', { before: place(before), after: place(row.position) }),
          },
          ...diagnosis.signals.map((signal) => ({
            label: cut(diagnosisTexts[signal.cause][locale].reason, 300),
            value: cut(evidenceText(signal, locale, format), 300),
          })),
        ],
        acceptance: before ? [t('rlTaskDone', { keyword: row.phrase, position: before })] : [],
        ...(row.measuredAt === null ? {} : { measuredAt: row.measuredAt }),
      },
    }
  }
}
// One task per keyword: the server answers with the open one when it exists already.
export function useLossTask(detail: LossDetail | undefined) {
  const { data, site } = usePage()
  const text = useTaskText()
  const [created, setCreated] = useState<{ keyword: string; task: TaskCreated }>()
  const { send } = actionClient(data.identity.session, site, undefined, () => Promise.resolve())
  return {
    // Tasks belong to the action center. Without it nobody could open one.
    offered:
      !!detail?.diagnosis.detected &&
      detail.diagnosis.lost > 0 &&
      detail.row.measuredAt !== null &&
      detail.row.baseline !== null &&
      site.canStart &&
      (site.modules?.includes('agents') ?? true),
    created: created && created.keyword === detail?.row.id ? created.task : undefined,
    create: async () => {
      if (!detail) throw new RequestError('not_found')
      const body = CreateTask.parse(text(detail))
      const task = await read(
        send('/workspaces/' + site.workspaceId + '/tasks', { method: 'POST', body }),
        TaskCreated,
      )
      setCreated({ keyword: detail.row.id, task })
    },
  }
}
// Opens the pages ahead for free. missing: no stored result page names them.
export function useAhead(r: Rankings, detail: LossDetail | undefined) {
  const queries = useQueryClient()
  const [missing, setMissing] = useState<string>()
  return {
    missing: missing !== undefined && missing === detail?.row.id,
    start: async () => {
      if (!detail) throw new RequestError('not_found')
      const { row, diagnosis } = detail
      const url = row.url ?? diagnosis.course?.url ?? row.baseline?.url
      const { id } = await r.api.compareAhead(row.id, url && URL.canParse(url) ? { url } : {})
      setMissing(id ? undefined : row.id)
      await queries.invalidateQueries({ queryKey: [...r.scope, 'loss'] })
    },
  }
}
