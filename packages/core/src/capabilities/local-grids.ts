import { instant } from '@crawlfoundry/contracts/agent/common'
import { Deleted, Restored } from '@crawlfoundry/contracts/agent/items'
import {
  AddGrid,
  ChangeGrid,
  Grid,
  GridOnly,
  GridProgress,
  GridRows,
  GridRuns,
  GridsInput,
  sample,
  SavedGrid,
  type GridRow,
} from '@crawlfoundry/contracts/agent/local'
import {
  AreaGridConfig,
  hasOperator,
  isBusinessSearch,
  mapsDepth,
  type AreaSchedule,
  type AreaScheduleId,
  type LocalGrid,
} from '@crawlfoundry/contracts/documents'
import { normalize } from '@crawlfoundry/contracts/keywords'
import { areaNowService, areaScheduleService, Fault } from '../index.ts'
import { readBusinesses } from '../local-businesses.ts'
import { programInput } from './transport.ts'
import { wrong } from './execute.ts'
import { fromTrash, toTrash } from './items.ts'
import { linkOf } from './local-query.ts'
import { fitting, homeOf } from './measuring.ts'
import { pages, slice } from './paging.ts'
import { capability, type Call } from './registry.ts'
import type { z } from 'zod'

// Reading and saving never ask for a price. Buying goes through purchases.
const service = ({ db }: Call) => areaScheduleService(db, () => undefined)
const time = (at: number | null) => (at === null ? null : instant(at))
const pageOfService = 30
const surfaceOf = ({ config }: AreaSchedule) => (config.surface === 'maps' ? 'maps' : 'organic')

const rowOf = (item: AreaSchedule): GridRow => ({
  ...{ id: item.id, version: item.version, surface: surfaceOf(item), location: item.config.location },
  business: item.config.business
    ? { id: item.config.business.id, name: item.config.business.name }
    : null,
  ...{ state: item.state, reason: item.reason, cadence: item.cadence },
  nextRunAt: item.state === 'active' ? time(item.nextAt) : null,
  ...{ grid: item.config.grid, radiusM: item.config.radiusM, devices: item.config.devices },
  ...{ keywords: item.config.keywords.length, checks: item.unitsPerRun },
})
function detail(call: Call, { item, run }: LocalGrid) {
  const payer = call.as('local', 'buy')
  // A search for a business is stored like a grid of one point.
  if (isBusinessSearch(item.config)) throw new Fault('not_found')
  const grid: AreaSchedule = { ...item, config: item.config }
  return {
    ...rowOf(grid),
    ...{ market: item.config.market, language: item.config.language, center: item.config.center },
    ...{ phrases: item.config.keywords, depth: item.config.depth },
    ...{ maximumRuns: item.maximumRuns, runs: item.admitted },
    approvedPerRunCents: payer ? item.quotedPerRunCents : null,
    approvedTotalCents: payer ? item.quotedTotalCents : null,
    lastRun: {
      ...{ state: run.state, reason: run.reason, at: time(run.at) },
      chargedCents: payer ? run.chargedCents : null,
    },
  }
}
// At most 100 grids per website.
export async function allGrids(call: Call) {
  const found: AreaSchedule[] = []
  for (let page = 1; ; page++) {
    const { items, total } = await service(call).list(call.actor, call.site.id, page)
    found.push(...items)
    if (page * pageOfService >= total) return found
  }
}

export const grids = capability({
  id: 'local.grids',
  right: 'read',
  paged: true,
  title: { de: 'Gespeicherte Raster', en: 'Saved grids' },
  text: {
    de: 'Gespeicherte Orte mit Raster, Zustand des Zeitplans und nächstem Lauf. draft ist ein Entwurf, der nichts misst.',
    en: 'Saved places with their grid, the state of the schedule and its next run. A draft measures nothing.',
  },
  input: GridsInput,
  output: GridRows,
  rest: { method: 'GET', path: '/local/grids' },
  untrusted: ['items.business.name', 'items.location'],
  example: { surface: 'organic' },
  async run(call, { surface, states }) {
    const rows = (await allGrids(call)).filter(
      (item) => (!surface || surfaceOf(item) === surface) && (!states || states.includes(item.state)),
    )
    const { items, ...rest } = slice(call.page, rows)
    return { ...rest, data: { items: items.map(rowOf) }, source: 'entered', link: linkOf(surface) }
  },
})
export const grid = capability({
  id: 'local.grid',
  right: 'read',
  title: { de: 'Ein Raster', en: 'One grid' },
  text: {
    de: 'Ein gespeichertes Raster mit Keywords, freigegebenem Betrag und letztem Lauf.',
    en: 'One saved grid with its keywords, the approved amount and the last run.',
  },
  input: GridOnly,
  output: Grid,
  rest: { method: 'GET', path: '/local/grids/{gridId}' },
  untrusted: ['phrases', 'business.name', 'location'],
  example: { gridId: sample.grid },
  async run(call, { gridId }) {
    const data = detail(call, await service(call).read(call.actor, call.site.id, gridId))
    return { data, source: 'entered', link: linkOf(data.surface) }
  },
})
export const progress = capability({
  id: 'local.progress',
  right: 'read',
  paged: true,
  usual: 10,
  title: { de: 'Laufende Messung', en: 'Measurement in progress' },
  text: {
    de: 'Zeigt gespeicherte Antworten je Punkt der laufenden Messung. Fragt nichts neu ab.',
    en: 'Stored answers per point of the open run. Pending points are still waiting, gaps got no result.',
  },
  input: GridOnly,
  output: GridProgress,
  rest: { method: 'GET', path: '/local/grids/{gridId}/progress' },
  untrusted: ['items.phrase'],
  example: { gridId: sample.grid },
  async run(call, { gridId }) {
    const now = areaNowService(call.db, service(call))
    const { run } = await now.read(call.actor, call.site.id, { grid: gridId })
    if (run?.points === null) throw new Fault('not_shared')
    const { items, ...rest } = slice(call.page, run?.points ?? [])
    return {
      ...rest,
      data: {
        open: run?.open ?? false,
        done: run?.done ?? null,
        checks: run?.units ?? null,
        items: run
          ? items.map((point) => ({
              ...point,
              phrase: run.keywords[point.keyword]!,
              deviceName: run.devices[point.device]!,
            }))
          : [],
      },
      missing: run ? [] : [{ fields: ['done', 'checks'], reason: 'not_measured' }],
      link: linkOf(),
    }
  },
})

export const runs = capability({
  id: 'local.runs',
  right: 'read',
  paged: true,
  title: { de: 'Läufe eines Rasters', en: 'Runs of a grid' },
  text: {
    de: 'Laufende und vergangene Messungen eines Rasters mit Kosten und den Kennungen der Ergebnisse, neueste zuerst.',
    en: 'Running and finished measurements of a grid with cost and the IDs of the results, newest first.',
  },
  input: GridOnly,
  output: GridRuns,
  rest: { method: 'GET', path: '/local/grids/{gridId}/runs' },
  example: { gridId: sample.grid },
  async run(call, { gridId }) {
    const found = await pages(
      call.page,
      pageOfService,
      (page) => service(call).runs(call.actor, call.site.id, gridId, page),
      pageOfService,
    )
    const payer = call.as('local', 'buy')
    const { items, ...rest } = fitting(call, found, ({ measurements }) => measurements.length + 2)
    return {
      ...rest,
      data: {
        items: items.map((run) => ({
          ...{ id: run.id, state: run.state, once: run.once, startedAt: instant(run.at) },
          ...{ finishedAt: time(run.finishedAt), checks: run.units },
          ...{ done: run.done, missing: run.missing },
          measurementIds: run.measurements,
          chargedCents: payer ? run.chargedCents : null,
        })),
      },
      link: linkOf(),
    }
  },
})

// ------------------------------------------------------------ saving

export const spoken = (keywords: string[] = []) => {
  // Such a phrase would be refused at the purchase.
  if (keywords.some((phrase) => hasOperator(normalize(phrase)))) throw wrong('keywords', 'custom')
}
async function store(
  call: Call,
  config: Record<string, unknown>,
  plan: Pick<AreaSchedule, 'cadence' | 'maximumRuns' | 'firstAt' | 'capPerRunCents' | 'capTotalCents'>,
  target?: { id: AreaScheduleId; version: number },
) {
  if (plan.firstAt !== null && plan.firstAt > Date.now() + 90 * 86_400_000)
    throw wrong('firstAt', 'too_big')
  const { item } = await service(call).change(call.actor, call.site.id, {
    ...{ action: 'save', ...target, ...plan },
    config: programInput(AreaGridConfig, config),
  })
  if (!item) throw new Fault('conflict')
  return detail(call, await service(call).read(call.actor, call.site.id, item.id))
}
// A preview may also refer to a saved grid, so it checks the centre here.
type NewGrid = Omit<z.output<typeof AddGrid>, 'cadence' | 'maximumRuns' | 'firstAt'>
export async function placed(
  call: Call,
  {
    businessId,
    center,
    location,
    ...asked
  }: Omit<NewGrid, 'center'> & {
    center?: NewGrid['center'] | undefined
  },
) {
  spoken(asked.keywords)
  const { items } = businessId ? await readBusinesses(call.db, call.actor, call.site.id) : { items: [] }
  const business = items.find(({ id }) => id === businessId)
  if (businessId && !business) throw new Fault('not_found')
  if (!center) throw wrong('center', 'required')
  const name = location ?? business?.name
  if (!name) throw wrong('location', 'required')
  if (business && asked.depth && asked.depth !== mapsDepth) throw wrong('depth', 'invalid_value')
  const { cid, placeId } = business ?? {}
  return programInput(AreaGridConfig, {
    ...{ engine: 'google', grid: '5x5', radiusM: 5000, devices: ['mobile'], depth: mapsDepth },
    ...{ ...(await homeOf(call)), ...asked, center, location: name },
    ...(business && {
      ...{ surface: 'maps', business: { id: business.id, name: business.name, cid, placeId } },
    }),
  })
}
export const addGrid = capability({
  id: 'local.grid_add',
  right: 'write',
  additive: true,
  title: { de: 'Raster anlegen', en: 'Add a grid' },
  text: {
    de: 'Speichert Ort, Raster und Keywords als Entwurf. Misst nichts und kostet nichts.',
    en: 'Saves a place, a grid and keywords as a draft. It measures nothing and costs nothing.',
  },
  input: AddGrid,
  output: SavedGrid,
  rest: { method: 'POST', path: '/local/grids' },
  untrusted: ['phrases', 'business.name', 'location'],
  example: {
    ...{ location: 'Berlin Mitte', center: { lat: 52.52, lon: 13.405 }, radiusM: 3000 },
    ...{ keywords: ['gärtnerei'], grid: '5x5', devices: ['mobile'] },
  },
  async run(call, { cadence, maximumRuns, firstAt, ...asked }) {
    const config = await placed(call, asked)
    const plan = {
      cadence: cadence ?? 'monthly',
      maximumRuns: maximumRuns ?? 1,
      firstAt: firstAt ? Date.parse(firstAt) : null,
    }
    const data = await store(call, config, { ...plan, capPerRunCents: null, capTotalCents: null })
    return { data: { ...data, stoppedSchedule: false }, link: linkOf(data.surface) }
  },
})
export const changeGrid = capability({
  id: 'local.grid_change',
  right: 'write',
  title: { de: 'Raster ändern', en: 'Change a grid' },
  text: {
    de: 'Ändert Ort, Keywords, Raster, Radius oder Rhythmus eines gespeicherten Rasters. Ein laufender Zeitplan wird dadurch zum Entwurf und misst erst wieder, wenn der neue Preis bestätigt ist.',
    en: 'Changes place, keywords, grid, radius or cadence of a saved grid. A running schedule becomes a draft and measures again only once its new price is confirmed.',
  },
  input: ChangeGrid,
  output: SavedGrid,
  rest: { method: 'PATCH', path: '/local/grids/{gridId}' },
  untrusted: ['phrases', 'business.name', 'location'],
  example: { gridId: sample.editedGrid, version: 0, keywords: ['gärtnerei', 'blumenladen'] },
  async run(call, { gridId, version, cadence, maximumRuns, firstAt: start, ...asked }) {
    spoken(asked.keywords)
    const { item } = await service(call).read(call.actor, call.site.id, gridId)
    if (isBusinessSearch(item.config)) throw new Fault('not_found')
    if (asked.location !== undefined && asked.location !== item.config.location && !asked.center)
      throw wrong('center', 'required')
    if (item.config.surface === 'maps' && asked.depth && asked.depth !== mapsDepth)
      throw wrong('depth', 'invalid_value')
    const { capPerRunCents, capTotalCents } = item
    const next = item.nextAt ?? item.firstAt
    const kept = next !== null && next > Date.now() ? next : null
    const data = await store(
      call,
      { ...item.config, ...asked },
      {
        ...{ cadence: cadence ?? item.cadence, maximumRuns: maximumRuns ?? item.maximumRuns },
        firstAt: start === undefined ? kept : start ? Date.parse(start) : null,
        ...{ capPerRunCents, capTotalCents },
      },
      { id: gridId, version },
    )
    return {
      data: { ...data, stoppedSchedule: item.state === 'active' },
      link: linkOf(data.surface),
    }
  },
})
export const removeGrid = capability({
  id: 'local.grid_delete',
  right: 'delete',
  title: { de: 'Raster löschen', en: 'Delete a grid' },
  text: {
    de: 'Legt ein Raster, dessen Zeitplan nicht läuft, für 30 Tage in den Papierkorb. Seine Messungen bleiben.',
    en: 'Puts a grid whose schedule is not running into the trash for 30 days. Its measurements stay.',
  },
  input: GridOnly,
  output: Deleted,
  rest: { method: 'DELETE', path: '/local/grids/{gridId}' },
  untrusted: ['label'],
  example: { gridId: sample.spareGrid },
  run: async (call, { gridId }) => ({ data: await toTrash(call, 'local.grid', gridId) }),
})
export const restoreGrid = capability({
  id: 'local.grid_restore',
  right: 'write',
  title: { de: 'Raster zurückholen', en: 'Restore a grid' },
  text: {
    de: 'Holt ein Raster aus dem Papierkorb zurück.',
    en: 'Brings a grid back from the trash.',
  },
  input: GridOnly,
  output: Restored,
  rest: { method: 'POST', path: '/local/grids/{gridId}/restore' },
  untrusted: ['label'],
  example: { gridId: sample.deletedGrid },
  run: async (call, { gridId }) => ({ data: await fromTrash(call, 'local.grid', gridId) }),
})
