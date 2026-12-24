import { Hono } from 'hono'
import { validator } from 'hono/validator'
import {
  ActivityInput,
  ActivityQuery,
  ContentSummary,
  DailyInput,
  DailyQuery,
  SearchDays,
  VisibilitySummary,
  VisitorDays,
} from '@crawlfoundry/contracts/reader'
import {
  CitationsInput,
  CitationsPage,
  CitationsQuery,
  VisibilityPeriod,
  VisibilityPeriodInput,
  VisibilityPeriodQuery,
} from '@crawlfoundry/contracts/visibility-citations'
import {
  contentSummary,
  searchDays,
  visibilityCitationsPage,
  visibilityPeriod,
  visibilitySummary,
  visitorDays,
} from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond } from '../transport.ts'

export function measurementReaderRoutes({ db, actor }: Services) {
  const daily = validator('query', (raw) => input(DailyQuery, raw))
  const activity = validator('query', (raw) => input(ActivityQuery, raw))
  return new Hono()
    .basePath('/api/v1/workspaces/:workspaceId/measurements')
    .get('/search', daily, async (c) => {
      const { span, cursor } = c.req.valid('query')
      const target = input(DailyInput, { ...c.req.param(), span: Number(span), cursor })
      return respond(c, SearchDays, await searchDays(db, await actor(c.req.raw), target), 200)
    })
    .get('/visitors', daily, async (c) => {
      const { span, cursor } = c.req.valid('query')
      const target = input(DailyInput, { ...c.req.param(), span: Number(span), cursor })
      return respond(c, VisitorDays, await visitorDays(db, await actor(c.req.raw), target), 200)
    })
    .get('/visibility', activity, async (c) => {
      const target = input(ActivityInput, { ...c.req.param(), span: Number(c.req.valid('query').span) })
      return respond(
        c,
        VisibilitySummary,
        await visibilitySummary(db, await actor(c.req.raw), target),
        200,
      )
    })
    .get(
      '/visibility-period',
      validator('query', (raw) => input(VisibilityPeriodQuery, raw)),
      async (c) => {
        const query = c.req.valid('query')
        const target = input(VisibilityPeriodInput, {
          ...c.req.param(),
          ...query,
          span: Number(query.span),
        })
        return respond(
          c,
          VisibilityPeriod,
          await visibilityPeriod(db, await actor(c.req.raw), target),
          200,
        )
      },
    )
    .get(
      '/visibility-citations',
      validator('query', (raw) => input(CitationsQuery, raw)),
      async (c) => {
        const query = c.req.valid('query')
        const target = input(CitationsInput, {
          ...c.req.param(),
          ...query,
          span: Number(query.span),
          page: Number(query.page ?? 1),
        })
        return respond(
          c,
          CitationsPage,
          await visibilityCitationsPage(db, await actor(c.req.raw), target),
          200,
        )
      },
    )
    .get('/content', activity, async (c) => {
      const target = input(ActivityInput, { ...c.req.param(), span: Number(c.req.valid('query').span) })
      return respond(c, ContentSummary, await contentSummary(db, await actor(c.req.raw), target), 200)
    })
}
