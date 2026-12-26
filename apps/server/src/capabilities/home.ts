import { Market } from '@crawlfoundry/contracts/keywords'
import { agentContext } from '@crawlfoundry/core'
import type { Call } from './registry.ts'

// The country and language a website is measured in unless the call names others.
export async function homeOf({ db, actor, site }: Pick<Call, 'db' | 'actor' | 'site'>) {
  const { sites } = await agentContext.connectionWebsites(db, actor)
  const home = sites.find(({ id }) => id === site.id)
  return {
    market: Market.shape.market.safeParse(home?.market).data,
    language: Market.shape.language.safeParse(home?.language).data,
  }
}
