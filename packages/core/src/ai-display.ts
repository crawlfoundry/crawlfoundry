import { account, type Tx } from '@crawlfoundry/database'
import { Fault } from './access.ts'

// Who turned AI off for themself orders no answer, no text and no agent in the app. Other people
// and connected programs go on, and so do the measurements of AI answers.
export async function requireAi(tx: Tx) {
  if (await account.aiHidden(tx)) throw new Fault('forbidden')
}
