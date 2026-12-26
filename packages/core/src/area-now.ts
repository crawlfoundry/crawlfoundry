import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import { AreaNow, MeasureShown, type DocumentId } from '@crawlfoundry/contracts/documents'
import { areaNow, areaSchedules, type Database, type Principal } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import type { areaScheduleService } from './area-schedules.ts'
import { moduleCommand, moduleQuery } from './modules.ts'

// Measures a stored grid from the map it is shown on, outside its schedule.
export function areaNowService(
  db: Database,
  areas: Pick<ReturnType<typeof areaScheduleService>, 'change'>,
) {
  const read = (actor: Principal, site: WorkspaceId, document: DocumentId) =>
    moduleQuery('keywords', db, actor, site, AreaNow, async (tx, s) => {
      if (!(await areaSchedules.manages(tx, s))) throw new Fault('forbidden')
      return areaNow.read(tx, s, { document })
    })

  // Buys at the price that was shown. `change` checks offer, price, balance and limits again.
  async function measure(actor: Principal, site: WorkspaceId, raw: MeasureShown) {
    const { id, version, keywords, devices, ...consent } = MeasureShown.parse(raw)
    const copy = await moduleCommand('keywords', db, actor, site, async (tx, s) => {
      if (!(await areaSchedules.manages(tx, s))) throw new Fault('forbidden')
      const item = await areaSchedules.copy(tx, s, { id, version, keywords, devices })
      if (typeof item === 'string') throw new Fault(item)
      // One that was accepted but has not started yet.
      if ((await areaNow.read(tx, s, { grid: id })).run?.open) throw new Fault('conflict')
      return item
    })
    return areas.change(actor, site, {
      ...{ action: 'activate', id: copy.id, version: copy.version },
      ...{ firstAt: null, maximumRuns: 1, ...consent },
    })
  }
  return { read, measure }
}
