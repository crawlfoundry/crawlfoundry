import { BacklinkOffer } from '@crawlfoundry/contracts/agent/market-data'
import { LinkCheckStarted } from '@crawlfoundry/contracts/link-checks'
import { work } from '@crawlfoundry/database'
import type { TestSystem } from '../setup.ts'
import { buy, linking } from './market-lists-fixture.ts'

export async function backlinkObjects(
  t: TestSystem,
  worker: Awaited<ReturnType<TestSystem['worker']>>,
  post: (path: string, body: unknown) => Promise<unknown>,
) {
  const { a } = t.fixture
  const domain = 'garten.example'
  const kept = { domain: 'magazin.example', links: 1 }
  const gone = { domain: 'frueher.example', links: 2 }
  await buy(t, a, 'linkReport', 5, linking([kept, gone]))
  await buy(t, a, 'linkReport', 2, linking([kept]))
  const gap = { domain: 'chance.example', links: 3, rank: 450 }
  await buy(t, a, 'linkReport', 1, {
    delivery: 'purchase',
    total: 1,
    report: { type: 'linkGap', rival: 'shop.example', rows: [gap] },
  })
  await work.markSiteCrawl(worker, true)
  const { check } = LinkCheckStarted.parse(await post('site/backlinks/verify', { domain }))
  // The other routes that visit pages answer as before, without a crawler.
  await work.markSiteCrawl(worker, false)
  const preview = { domain, packages: ['overview'] }
  const { orders, maximumCents } = BacklinkOffer.parse(await post('site/backlinks/preview', preview))
  return {
    'POST site/backlinks/preview': { body: preview },
    'POST site/backlinks/buy': { body: { orders, maximumCents, confirmed: true } },
    'POST site/backlinks/gaps': { body: {} },
    'POST site/backlinks/verify': { body: { domain } },
    'POST site/backlinks/verification': { body: { id: check.id } },
    'POST site/backlinks/verifications': { body: {} },
    'POST site/backlinks/mark': { body: { domains: [kept.domain], flag: 'important' } },
    'POST site/backlinks/tasks/gaps': { body: { domains: [gap.domain] } },
    'POST site/backlinks/tasks/lost': { body: { domains: [gone.domain] } },
  }
}
