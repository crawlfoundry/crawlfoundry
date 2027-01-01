import { useMemo } from 'react'
import { hc } from 'hono/client'
import type { Site } from '@crawlfoundry/contracts/access'
import type { CompetitorApi } from '@crawlfoundry/server/competitors'
import {
  StudyConfirm,
  StudyDetail,
  StudyHead,
  StudyHeads,
  StudyIdea,
  StudyNotices,
  StudyPlan,
  StudyQuote,
  StudyRows,
  StudyScope,
  StudyStart,
  StudyWatch,
  type StudyPage,
  type StudyTarget,
  type StudyText,
} from '@crawlfoundry/contracts/competitor-study'
import { read } from './api.ts'
import { usePage } from './context.ts'

// One page of the articles, and how many of them load at once.
const slice = 50
const together = 4

// Typed client of the deep analysis of one competitor.
export function competitorStudyApi(session: string, { workspaceId, accessRevision }: Site) {
  const headers = { 'X-Crawl-Session': session, 'X-Crawl-Access': accessRevision }
  const route = hc<CompetitorApi>('/', { headers }).api.v1.workspaces[':workspaceId'].competitors
  const param = { workspaceId }
  const one = (id: string) => ({ ...param, id })
  return {
    // What is stored, what is missing and how many pages a run reads. Fetches nothing.
    plan: (json: StudyScope, signal: AbortSignal) =>
      read(
        route.studies.plan.$post({ param, json: StudyScope.parse(json) }, { init: { signal } }),
        StudyPlan,
      ),
    list: (host: string, signal: AbortSignal) =>
      read(route.studies.$get({ param, query: { host, page: '1' } }, { init: { signal } }), StudyHeads),
    // By its ID or its number inside the website.
    detail: (key: string | number, signal: AbortSignal) =>
      read(route.studies[':id'].$get({ param: one(String(key)) }, { init: { signal } }), StudyDetail),
    // Every article of a finished run. The map draws all of them and the table sorts all of them.
    pages: async (id: string, signal: AbortSignal) => {
      const load = (page: number) =>
        read(
          route.studies[':id'].pages.$get(
            {
              param: one(id),
              query: { page: String(page), sort: 'strength', descending: 'true' },
            },
            { init: { signal } },
          ),
          StudyRows,
        )
      const first = await load(1)
      const items: StudyPage[] = [...first.items]
      const last = Math.ceil(first.total / slice)
      for (let from = 2; from <= last; from += together) {
        const next = Array.from({ length: Math.min(together, last - from + 1) }, (_, i) =>
          load(from + i),
        )
        for (const { items: more } of await Promise.all(next)) items.push(...more)
      }
      return items
    },
    // Reads public pages of the competitor. Buys nothing.
    start: (json: StudyStart) =>
      read(route.studies.$post({ param, json: StudyStart.parse(json) }), StudyHead),
    cancel: (id: string) =>
      read(route.studies[':id'].cancel.$post({ param: one(id), json: {} }), StudyHead),
    // Binds an own page to a strategy. The server checks that the page exists.
    target: ({ id, ...json }: StudyTarget) =>
      read(route.studies[':id'].target.$post({ param: one(id), json }), StudyIdea),
    watched: ({ host, period, market, filter }: StudyScope, signal: AbortSignal) => {
      const { location } = market
      // The route takes flat values and hands its handler the whole scope.
      const flat = {
        ...{ host, from: period.from, to: period.to },
        ...{ market: market.market, device: market.device, language: market.language },
        ...(location !== null && { location: String(location) }),
        filter: JSON.stringify(filter),
      }
      const query = flat as typeof flat & { period: string }
      return read(route.studies.watch.$get({ param, query }, { init: { signal } }), StudyWatch)
    },
    watch: (json: StudyWatch) =>
      read(route.studies.watch.$post({ param, json: StudyWatch.parse(json) }), StudyWatch),
    notices: (signal: AbortSignal) =>
      read(route.studies.notices.$get({ param }, { init: { signal } }), StudyNotices),
    seen: (id: string) => read(route.studies[':id'].seen.$post({ param: one(id), json: {} }), StudyHead),
    // The binding price of better wording. Only the confirmation spends money.
    wordingPrice: ({ id, language }: StudyText) =>
      read(
        route.studies[':id']['wording-preview'].$post({ param: one(id), json: { language } }),
        StudyQuote,
      ),
    wordingBuy: (value: StudyConfirm) => {
      const { id, ...json } = StudyConfirm.parse(value)
      return read(route.studies[':id']['wording-confirm'].$post({ param: one(id), json }), StudyDetail)
    },
  }
}
export type StudyApi = ReturnType<typeof competitorStudyApi>

export function useStudyApi(): StudyApi {
  const { data, site } = usePage()
  const { session } = data.identity
  return useMemo(
    () => competitorStudyApi(session, site),
    [session, site.workspaceId, site.accessRevision],
  )
}
