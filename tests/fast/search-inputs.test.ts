import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { z } from 'zod'
import { CheckPreview } from '@crawlfoundry/contracts/agent/ai-visibility'
import { BingLinksInput, BingRowsInput } from '@crawlfoundry/contracts/agent/bing-api'
import { SearchTerm } from '@crawlfoundry/contracts/agent/common'
import { BusinessesInput, LocalSpan, LocalTimelineInput } from '@crawlfoundry/contracts/agent/local'
import {
  BacklinksPreview,
  CompetitorsPreview,
  DomainsPreview,
} from '@crawlfoundry/contracts/agent/market-data'
import { ResearchFilter } from '@crawlfoundry/contracts/agent/research'
import { CustomerChangeInput, SiteChangeInput } from '@crawlfoundry/contracts/agent/sites'
import { SpeedInput, SpeedUpdateInput } from '@crawlfoundry/contracts/agent/speed-api'
import { GoalPagesInput, VisitorGoalsInput } from '@crawlfoundry/contracts/agent/visitor-goals-api'

function invalid(schema: z.ZodType, input: unknown, path: string) {
  const result = schema.safeParse(input)
  assert.ok(!result.success)
  assert.deepEqual(
    result.error.issues.map((issue) => issue.path.join('.')),
    [path],
  )
}

await test('search trims edges and composes decomposed umlauts, including Bing', () => {
  const search = '  gärtnerei  '.normalize('NFD')
  assert.equal(SearchTerm.parse(search), 'gärtnerei')
  for (const schema of [BusinessesInput, BingRowsInput, BingLinksInput])
    assert.equal(schema.parse({ search }).search, 'gärtnerei')
})

await test('research bounds match integer counts, difficulty and CPC in cents', () => {
  for (const field of ['volumeMin', 'difficultyMax', 'wordsMax', 'cpcMin', 'cpcMax'])
    invalid(ResearchFilter, { [field]: 0.5 }, field)
  assert.equal(ResearchFilter.parse({ cpcMin: 1 }).cpcMin, 1)
})

await test('outer inputs report the offending field before invoking the service', () => {
  for (const schema of [LocalSpan, LocalTimelineInput]) invalid(schema, { search: 'a\nb' }, 'search')
  for (const schema of [VisitorGoalsInput, GoalPagesInput])
    invalid(schema, { channel: 'a\nb' }, 'channel')
  invalid(CheckPreview, { question: 'a\nb', assistants: ['gemini'] }, 'question')
  invalid(SpeedInput, { competitor: '   ' }, 'competitor')
  invalid(SpeedInput, { page: '   ' }, 'page')
  invalid(SpeedUpdateInput, { pages: ['   '] }, 'pages.0')
  const domain = ('a'.repeat(62) + '.').repeat(3) + 'b'.repeat(62)
  for (const schema of [DomainsPreview, BacklinksPreview]) invalid(schema, { domain }, 'domain')
  invalid(CompetitorsPreview, { domains: [domain] }, 'domains.0')
})

await test('site and client names reject control characters in the input', () => {
  invalid(SiteChangeInput, { name: 'A\nB' }, 'name')
  invalid(CustomerChangeInput, { customerId: 'own', client: 'A\u0001B' }, 'client')
})
