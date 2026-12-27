import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  AreaNow,
  AskAreaNow,
  MeasureShown,
  PreviewShown,
  type AreaGridConfig,
  type DocumentId,
  type MeasureGrid,
} from '@crawlfoundry/contracts/documents'
import { areaNow, areaSchedules, type Database, type Principal } from '@crawlfoundry/database'
import { Fault } from './access.ts'
import type { areaScheduleService } from './area-schedules.ts'
import { moduleCommand, moduleQuery } from './modules.ts'

export function gridChoice(
  config: AreaGridConfig,
  { keywords, devices }: Pick<MeasureGrid, 'keywords' | 'devices'>,
) {
  const field = keywords?.some((word) => !config.keywords.includes(word))
    ? 'keywords'
    : devices?.some((device) => !config.devices.includes(device))
      ? 'devices'
      : null
  if (field) throw new Fault('invalid_request', { fields: [{ path: field, issue: 'invalid_value' }] })
  return { ...config, keywords: keywords ?? config.keywords, devices: devices ?? config.devices }
}

// Measures a stored grid from the map it is shown on, outside its schedule.
export function areaNowService(
  db: Database,
  areas: Pick<ReturnType<typeof areaScheduleService>, 'change' | 'preview'>,
) {
  const read = (actor: Principal, site: WorkspaceId, by: DocumentId | AskAreaNow) =>
    moduleQuery('keywords', db, actor, site, AreaNow, async (tx, s) => {
      if (!(await areaSchedules.manages(tx, s))) throw new Fault('forbidden')
      const query = AskAreaNow.parse(typeof by === 'string' ? { document: by } : by)
      const found = await areaNow.read(tx, s, query)
      if ('grid' in query && !found.grid) throw new Fault('not_found')
      return found
    })

  async function preview(actor: Principal, site: WorkspaceId, raw: PreviewShown) {
    const input = PreviewShown.parse(raw)
    const { grid, run } = await read(actor, site, { grid: input.id })
    if (!grid) throw new Fault('not_found')
    if (grid.version !== input.version || run?.open) throw new Fault('conflict')
    return areas.preview(actor, site, {
      config: gridChoice(grid.config, input),
      cadence: grid.cadence,
      maximumRuns: 1,
      firstAt: null,
      capPerRunCents: null,
      capTotalCents: null,
    })
  }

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
  return { read, preview, measure }
}
