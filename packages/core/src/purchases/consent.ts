import { providerSettings, type Database, type Principal } from '@crawlfoundry/database'
import { Fault } from '../fault.ts'
import { logged } from '../log.ts'
import { namePayer } from './payer.ts'

// True while programs get no bought data here because the administrator has not confirmed yet
// that the contract of the supplier allows it (program_consent.sql).
export async function consentMissing(db: Database, actor: Principal) {
  if ((db.serviceMode ?? 'selfhost') !== 'selfhost') return false
  const missing = await db
    .read(actor, async (tx) => {
      await namePayer(db, tx)
      return providerSettings.programsUnconfirmed(tx)
    })
    // The refusal itself stands, only its explanation is missing.
    .catch(logged('consent.unread'))
  return missing === true
}
// The same for the second supplier, whose consent is one of its own (supplier_consent.sql).
export const secondUnconfirmed = () =>
  new Fault('not_shared', {
    reason: 'consent_missing',
    fields: [{ path: 'supplier', issue: 'custom' }],
  })
// not_shared has several causes. The one that a person can remove at once is named.
export async function withCause(db: Database, actor: Principal, error: unknown) {
  if (!(error instanceof Fault) || error.code !== 'not_shared') return error
  // Whoever refused knew already which supplier it is about.
  if (error.details.reason === 'consent_missing') return error
  return (await consentMissing(db, actor))
    ? new Fault('not_shared', { reason: 'consent_missing' })
    : error
}
