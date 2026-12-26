import { z } from 'zod'
import { keywordDiscovery, type Database, type Owner, type Principal } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { siteOf } from './exports.ts'
import { moduleQuery } from './modules.ts'

// A file cannot say what is missing in it. If one purchase behind it may not leave, there is none.
export async function release(
  db: Database,
  { actor, owner }: { actor: Principal; owner: Owner },
  ...kinds: keywordDiscovery.TaskRow['kind'][]
) {
  const allowed = await moduleQuery('keywords', db, actor, siteOf(owner), z.boolean(), (tx) =>
    keywordDiscovery.released(tx, kinds),
  )
  if (!allowed) throw new Fault(actor.kind === 'session' ? 'forbidden' : 'not_shared')
}
