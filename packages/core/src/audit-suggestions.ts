import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import type { Missing } from '@crawlfoundry/contracts/agent/common'
import { WorkList, type CreatePackage } from '@crawlfoundry/contracts/evidence'
import { findingTitle } from '@crawlfoundry/contracts/audit-export'
import { evidence, type Database, type Principal } from '@crawlfoundry/database'
import { auditOverview } from './audit-reader.ts'
import { Fault } from './fault.ts'
import { siteLocale } from './market-access.ts'
import { moduleQuery } from './modules.ts'
import { partOf } from './person-or-grant.ts'

export type AuditSuggestion = {
  title: string
  finding: CreatePackage
  path: string
  status: number | null
  fresh: boolean
}
// What the newest audit found and nobody made a task of yet: what got worse, then what to fix
// first. Notices and accepted findings are no work. reader names who may read the audit.
export async function auditSuggestions(
  db: Database,
  actor: Principal,
  reader: Principal | undefined,
  site: WorkspaceId,
): Promise<{ missing: Missing['reason'] } | { checkedAt: number; items: AuditSuggestion[] }> {
  const locale = await siteLocale(db, actor, site)
  const found = await partOf(reader, (as) =>
    auditOverview(db, as, site, { examples: true, locale }).catch((error: unknown) => {
      if (error instanceof Fault && error.code === 'not_found') return null
      throw error
    }),
  )
  if (!found) return { missing: 'not_measured' }
  if ('missing' in found) return found
  const { packages } = await moduleQuery('agents', db, actor, site, WorkList, (tx, s) =>
    evidence.list(tx, s),
  )
  const known = new Set(
    packages.flatMap(({ state, before }) =>
      state !== 'fixed' && before.state === 'retained' && before.snapshot
        ? [before.snapshot.rule + ' ' + before.snapshot.path]
        : [],
    ),
  )
  const worse = new Set(found.worse.map(({ rule }) => rule))
  const rows = [...found.worse, ...found.fixFirst.filter(({ rule }) => !worse.has(rule))]
  const { auditId, checkedAt } = found.run
  const items = rows.flatMap(({ rule, severity, examples }): AuditSuggestion[] =>
    severity === 'info'
      ? []
      : (examples ?? []).flatMap(({ urlId, path, status, excepted }) =>
          excepted || known.has(rule + ' ' + path)
            ? []
            : [
                {
                  title: findingTitle({ rule, path, status }, locale),
                  finding: { auditId, urlId, rule },
                  ...{ path, status, fresh: worse.has(rule) },
                },
              ],
        ),
  )
  return { checkedAt, items }
}
