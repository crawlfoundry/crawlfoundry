import { z } from 'zod'
import {
  AutomaticBackup,
  Setup,
  OperatorDiagnostics,
  type SetupInput,
  type Language,
} from '@crawlfoundry/contracts/session'
import { installation, type Database, type Principal } from '@crawlfoundry/database'
import { Fault, digest } from './access.ts'

export const needsSetup = installation.needsSetup
export async function checkSetupCode(db: Database, code: string) {
  const ticket = digest(code)
  if (!(await installation.checkTicket(db, ticket))) throw new Fault('forbidden')
  return ticket
}
export async function setupOwner(
  db: Database,
  body: SetupInput,
  hashPassword: (password: string) => Promise<string>,
  fallback: Language = 'en',
) {
  const { code, email, password, organization, domain, name, language, theme } = Setup.parse(body)
  // Keep the original account-only request separate from the guided site setup.
  if (domain && !organization && !name && !language) throw new Fault('invalid_request')
  const ticket = await checkSetupCode(db, code)
  if (
    !(await installation.provision(
      db,
      ticket,
      email,
      await hashPassword(password),
      organization,
      domain,
      name,
      language ?? fallback,
      theme,
    ))
  )
    throw new Fault('forbidden')
}
export async function requireOperator(db: Database, actor: Principal) {
  if (actor.kind !== 'session' || !(await installation.operatorAccess(db, actor)))
    throw new Fault('forbidden')
}

// Deliveries and repairs also write system events. The page lists only the ones it can name.
const Recorded = z.looseObject({ events: z.array(z.looseObject({ event: z.string() })) })
const named = OperatorDiagnostics.shape.events.element.shape.event

export async function automaticBackup(db: Database, actor: Principal) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const result = await installation.automaticBackup(db, actor)
  if (!result) throw new Fault('not_found')
  return AutomaticBackup.parse(result)
}
export async function requestBackup(db: Database, actor: Principal) {
  await requireOperator(db, actor)
  if (!(await installation.requestBackup(db, actor))) {
    if ((await automaticBackup(db, actor)).state === 'off') throw new Fault('not_configured')
    throw new Fault('unavailable')
  }
  return { requested: true } as const
}
export async function operatorStatus(db: Database, actor: Principal, release?: string) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const status = await installation.operatorStatus(db, actor, release)
  if (!status) throw new Fault('not_found')
  const { events, ...rest } = Recorded.parse(status)
  return OperatorDiagnostics.parse({
    ...rest,
    events: events.filter(({ event }) => named.safeParse(event).success),
  })
}
