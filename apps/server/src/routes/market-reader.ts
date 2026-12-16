import { Hono } from 'hono'
import { validator } from 'hono/validator'
import {
  MarketCatalogue,
  MarketEvidence,
  MarketListInput,
  MarketReadInput,
  MarketQuery,
} from '@crawlfoundry/contracts/reader'
import { marketCatalogue, marketEvidence } from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond } from '../transport.ts'

function page({ limit, ...query }: MarketQuery) {
  return { ...query, ...(limit === undefined ? {} : { limit: Number(limit) }) }
}

export function marketReaderRoutes({ db, actor }: Services) {
  const query = validator('query', (raw) => input(MarketQuery, raw))
  return new Hono()
    .basePath('/api/v1/workspaces/:workspaceId/market/:kind')
    .get('/', query, async (c) => {
      const target = input(MarketListInput, { ...c.req.param(), ...page(c.req.valid('query')) })
      return respond(c, MarketCatalogue, await marketCatalogue(db, await actor(c.req.raw), target), 200)
    })
    .get('/:id', query, async (c) => {
      const target = input(MarketReadInput, { ...c.req.param(), ...page(c.req.valid('query')) })
      return respond(c, MarketEvidence, await marketEvidence(db, await actor(c.req.raw), target), 200)
    })
}
