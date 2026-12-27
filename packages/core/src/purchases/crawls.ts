import { SiteCrawl } from '@crawlfoundry/contracts/audit'
import { admissions, auditPerformance, purchaseCover } from '@crawlfoundry/database'
import { workspaceCommand } from '../access.ts'
import { decimal } from '../amount.ts'
import { renderingEnabled, requireCrawlDomain, startSiteCrawl } from '../audit.ts'
import { crawlCost } from '../crawl-price.ts'
import { Fault } from '../fault.ts'
import { purchaseSource } from './source.ts'

const validFor = 300_000

// A crawl of the own website where our own computing has a price. Elsewhere it is free and
// nothing is sold here. Every crawl reads the pages again, so nothing is ever reused.
export const siteCrawls = () =>
  purchaseSource({
    kind: 'audit.crawl',
    input: SiteCrawl,
    order: SiteCrawl,
    offer: ({ db, actor, site }, choice) =>
      workspaceCommand(db, actor, site, async (tx, s) => {
        requireCrawlDomain(s.domain)
        const { origin, online } = await admissions.siteCrawlStatus(tx, s)
        const { rendering, pageLimit } = choice
        if (!origin || !online || (rendering === 'all' && !renderingEnabled()))
          throw new Fault('unavailable')
        const running = await admissions.runningCrawl(tx, s)
        const { compute: rates, available, limits } = await admissions.lockResources(tx, s, Date.now)
        const cost =
          rates &&
          crawlCost(
            rates,
            pageLimit,
            renderingEnabled(),
            rendering,
            await auditPerformance.labPages(tx, s),
          )
        const maximumCents = cost?.maximumCents ?? 0
        // The sum is rounded once. The pages come first, the lab shows what it adds.
        const pageCents = Math.min(
          maximumCents,
          Math.ceil((pageLimit * (cost?.centsPer1000 ?? 0)) / 1000),
        )
        const needed = { cents: maximumCents, jobs: 1, pages: pageLimit }
        const buys = cost && !running.length
        return {
          payer: 'wallet' as const,
          items: buys
            ? [
                {
                  item: cost.rendered ? 'rendered_pages' : 'crawled_pages',
                  quantity: pageLimit,
                  unitPrice: decimal(BigInt(cost.centsPer1000), 100_000n),
                  fee: null,
                  cents: pageCents,
                },
                ...(cost.lighthouseUrls
                  ? [
                      {
                        item: 'lab_measurements',
                        quantity: cost.lighthouseUrls,
                        unitPrice: decimal(BigInt(rates.lighthousePer100), 10_000n),
                        fee: null,
                        cents: maximumCents - pageCents,
                      },
                    ]
                  : []),
              ]
            : [],
          reused: { count: 0, times: [] },
          running,
          maximumCents: buys ? maximumCents : 0,
          supplierUsd: null,
          availableCents: (await purchaseCover(tx, s, maximumCents)).availableCents,
          blocked: limits.some(({ unit, remaining }) => remaining < needed[unit])
            ? ('limit' as const)
            : available < maximumCents
              ? ('balance' as const)
              : null,
          expiresAt: Date.now() + validFor,
          quotes: [],
          needs: [],
          order: buys
            ? {
                ...choice,
                priceVersion: cost.priceVersion,
                maximumCents,
                lighthouseUrls: cost.lighthouseUrls,
              }
            : null,
        }
      }),
    async accept({ db, actor, site }, order, key) {
      await startSiteCrawl(db, actor, site, key, order)
    },
  })
