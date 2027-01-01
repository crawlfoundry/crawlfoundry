import assert from 'node:assert/strict'
import { connectSearch, watchPages } from '../db/index-fixture.ts'
import { readAt, search, storeReport } from '../db/measured-fixture.ts'
import type { PlainTexts, Prepared } from './prepared.ts'
import { googleUpdateTexts } from './rankings.ts'

const [advice, address] = ['advice of this product', 'an address this server builds']
export const plainTexts: PlainTexts = {
  'search_console.summary': googleUpdateTexts,
  'search_console.series': googleUpdateTexts,
  'search_console.connect_link': { url: address },
  'search_console.movers': { advice },
  'search_console.opportunities': {
    ...{ 'advice.near': advice, 'advice.lowCtr': advice, 'advice.overlap': advice },
  },
  'search_console.index_export': { name: 'the file name this server builds', url: address },
}

// A connected property with a stored report and a watch over two pages.
export async function prepare({ admin, owner, site }: Prepared) {
  assert.equal(owner.kind, 'session')
  const {
    rows: [installation],
  } = await admin.query<{ epoch: string }>('SELECT epoch FROM app.installation')
  assert.ok(installation)
  const t = { admin, epoch: installation.epoch }
  const source = await connectSearch(t, site, owner.subject)
  await storeReport(t, source, search)
  await watchPages(t, site, source, ['/rosen', '/scheren'], readAt)
}
