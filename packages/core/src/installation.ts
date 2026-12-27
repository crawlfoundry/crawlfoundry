import { Setup, OperatorDiagnostics, type SetupInput } from '@crawlfoundry/contracts/session'
import { installation, type Database, type Principal } from '@crawlfoundry/database'
import { Fault, digest } from './access.ts'

export const needsSetup = installation.needsSetup
export async function setupOwner(
  db: Database,
  body: SetupInput,
  hashPassword: (password: string) => Promise<string>,
) {
  const { code, email, password, organization, domain } = Setup.parse(body)
  // A website needs the organization that owns it.
  if (domain && !organization) throw new Fault('invalid_request')
  const ticket = digest(code)
  if (!(await installation.checkTicket(db, ticket))) throw new Fault('forbidden')
  if (
    !(await installation.provision(
      db,
      ticket,
      email,
      await hashPassword(password),
      organization,
      domain,
    ))
  )
    throw new Fault('forbidden')
}
export async function requireOperator(db: Database, actor: Principal) {
  if (actor.kind !== 'session' || !(await installation.operatorAccess(db, actor)))
    throw new Fault('forbidden')
}

export async function operatorStatus(db: Database, actor: Principal, release?: string) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const status = await installation.operatorStatus(db, actor, release)
  if (!status) throw new Fault('not_found')
  return OperatorDiagnostics.parse(status)
}
