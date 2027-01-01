import { z } from 'zod'
import {
  MarketOffer,
  MarketReceipt,
  RequestedSelection,
  TakeMarket,
} from '@crawlfoundry/contracts/market-library'
import { libraryOf, availableEntries, takeMarket } from '../market-library.ts'
import { Fault } from '../access.ts'
import { capability } from './registry.ts'

export function marketImports(area: 'domains' | 'backlinks') {
  const kind = area === 'domains' ? ('domainSnapshot' as const) : ('marketLinks' as const)
  const selection = {
    kind,
    domain: 'beispiel.de',
    market: { market: 'DE', language: 'de', device: 'desktop', engine: 'google', location: null },
    from: '2026-01-01',
    to: '2026-01-31',
    page: 1,
  } as const
  const path = '/' + area + '/library'
  return [
    capability({
      id: `${area}.library`,
      right: 'read',
      title: { de: 'Vorhandene Daten suchen', en: 'Find library data' },
      text: {
        de: 'Welche Daten kannst du kostenlos übernehmen?',
        en: 'Find free library entries for this domain and period.',
      },
      input: z.strictObject({ selection: RequestedSelection }),
      output: z.strictObject({
        items: z.array(MarketOffer.omit({ token: true }).extend({ reference: MarketOffer.shape.token })),
        total: z.int(),
      }),
      untrusted: ['items.info'],
      rest: { method: 'POST', path: path + '/search' },
      example: { selection },
      async run({ db, site, actor }, input) {
        if (input.selection.kind !== kind) throw new Fault('invalid_request')
        const { items, total } = await availableEntries(db, actor, site.id, input.selection)
        return {
          data: { items: items.map(({ token, ...row }) => ({ ...row, reference: token })), total },
        }
      },
    }),
    capability({
      id: `${area}.take_market`,
      right: 'write',
      idempotent: true,
      additive: true,
      title: { de: 'Vorhandene Daten übernehmen', en: 'Import library data' },
      text: {
        de: 'Speichert den gewählten Eintrag kostenlos auf dieser Website.',
        en: 'Save a selected free library entry on this site.',
      },
      input: TakeMarket.omit({ token: true }).extend({ reference: TakeMarket.shape.token }),
      output: MarketReceipt,
      rest: { method: 'POST', path },
      example: { selection, reference: '0'.repeat(64), maximumCents: 0, confirmed: true },
      async run({ db, actor, site }, { reference, ...input }) {
        if (input.selection.kind !== kind) throw new Fault('invalid_request')
        return {
          data: await takeMarket(db, actor, site.id, { ...input, token: reference }, libraryOf(db)),
        }
      },
    }),
  ]
}
