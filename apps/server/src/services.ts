import type { Database, Principal } from '@crawlfoundry/database'
export type Services = { db: Database; actor: (request: Request) => Promise<Principal> }
