import { Market } from '@crawlfoundry/contracts/keywords'
import type { Principal } from '@crawlfoundry/database'
import { agentContext } from '../index.ts'
import { siteMarket } from '../market-access.ts'
import type { Call } from './registry.ts'
import { programInput } from './transport.ts'

type Asked = Pick<Call, 'db' | 'site'> & { actor: Principal }
// The country and language a website is measured in unless the call names others.
export async function homeOf({ db, actor, site }: Asked) {
  // A run, a chat and a person belong to no connection and read one website.
  const home =
    actor.kind === 'api' || actor.kind === 'mcp'
      ? (await agentContext.connectionWebsites(db, actor)).sites.find(({ id }) => id === site.id)
      : await siteMarket(db, actor, site.id)
  return {
    market: Market.shape.market.safeParse(home?.market).data,
    language: Market.shape.language.safeParse(home?.language).data,
  }
}
// The place a call measures in. It names the country or language it could not find.
export const marketOf = async (call: Asked, asked: object) =>
  programInput(Market, { ...(await homeOf(call)), location: null, engine: 'google', ...asked })
