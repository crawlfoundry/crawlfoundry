import { sample } from '@crawlfoundry/contracts/agent/keywords'
import { purchaseSample } from '@crawlfoundry/contracts/agent/purchases'
import { digest, purchaseService } from '@crawlfoundry/core'
import type { Connected, PlainTexts } from './prepared.ts'

const built = 'an address this server builds'
const named = 'a reason this server names'
export const plainTexts: PlainTexts = {
  'purchases.confirm': { 'approval.url': built, reason: named },
  'purchases.ask': { 'approval.url': built, reason: named },
  'purchases.withdraw': { 'approval.url': built, reason: named },
}

// A preview belongs to the connection that asked for it.
export async function connected({ admin, app, site, programFor, origin, keywordRates }: Connected) {
  const { token, channel, connection, address } = programFor('purchases')
  const resource = new URL(address, origin).href
  const actor = {
    kind: channel,
    digest: digest(token),
    client: '',
    resource,
    area: 'keywords',
    right: 'buy',
  }
  await purchaseService(app, { keywordRates }, origin).preview(
    { actor: actor as Connected['owner'], site },
    'keywords.data',
    { data: 'metrics', depth: null, fresh: false, ids: [sample.planned] },
  )
  await admin.query('UPDATE jobs.agent_offer SET id=$1 WHERE grant_id=$2', [
    purchaseSample,
    connection.id,
  ])
}
