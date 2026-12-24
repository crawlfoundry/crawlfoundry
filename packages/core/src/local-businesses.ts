import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  AreaRunReport,
  LocalBusinessPage,
  type AreaScheduleId,
  type LocalBusinessCommand,
} from '@crawlfoundry/contracts/documents'
import { localBusinesses, settings, type Database, type Principal } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { moduleCommand, moduleQuery } from './modules.ts'

export function readBusinesses(db: Database, actor: Principal, site: WorkspaceId) {
  return moduleQuery('keywords', db, actor, site, LocalBusinessPage, localBusinesses.read)
}

// Following a place is free. A link or an identifier is read in the browser, and the
// server never opens a foreign address for it.
export function changeBusiness(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  command: LocalBusinessCommand,
) {
  return moduleCommand('keywords', db, actor, site, async (tx, s) => {
    const refused = await localBusinesses.change(tx, s, command)
    if (refused) throw new Fault(refused)
    return localBusinesses.read(tx, s)
  })
}

export function lastAreaRun(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  schedule: AreaScheduleId,
) {
  return moduleQuery('keywords', db, actor, site, AreaRunReport, async (tx, s) => {
    if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
    const report = await localBusinesses.lastRun(tx, s, schedule)
    if (!report) throw new Fault('not_found')
    return report
  })
}
