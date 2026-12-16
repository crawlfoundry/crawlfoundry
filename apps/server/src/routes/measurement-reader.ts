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
import { contentSummary, searchDays, visibilitySummary, visitorDays } from '@crawlfoundry/core'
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
    .get('/content', activity, async (c) => {
      const target = input(ActivityInput, { ...c.req.param(), span: Number(c.req.valid('query').span) })
      return respond(c, ContentSummary, await contentSummary(db, await actor(c.req.raw), target), 200)
    })
}
