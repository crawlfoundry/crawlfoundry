import { z } from 'zod'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  AreaRunReport,
  AreaLocationQuery,
  AreaLocations,
  MapsReferenceInput,
  MapsResolution,
  EditBusiness,
  LocalBusinessPage,
  SaveBusinessReference,
  type AreaScheduleId,
  type LocalBusinessCommand,
  type MapsIdentity,
} from '@crawlfoundry/contracts/documents'
import {
  areaSchedules,
  localBusinesses,
  marketAccess,
  type Database,
  type Principal,
} from '@crawlfoundry/database'
import { areaLocations, resolveMapsLink } from './location-lookup.ts'
import { Fault } from './access.ts'
import { moduleCommand, moduleQuery } from './modules.ts'

export function readBusinesses(db: Database, actor: Principal, site: WorkspaceId) {
  return moduleQuery('keywords', db, actor, site, LocalBusinessPage, localBusinesses.read)
}

export function searchAreaLocations(db: Database, actor: Principal, site: WorkspaceId, raw: string) {
  const { q } = AreaLocationQuery.parse({ q: raw })
  return moduleQuery('keywords', db, actor, site, AreaLocations, async (tx, s) => {
    const { market } = await marketAccess.siteMarket(tx, s)
    return areaLocations(q, await localBusinesses.read(tx, s), market)
  })
}

export async function resolveBusinessReference(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  reference: string,
) {
  const input = MapsReferenceInput.shape.reference.parse(reference)
  await moduleQuery('keywords', db, actor, site, z.boolean(), () => Promise.resolve(true))
  const result = await resolveMapsLink(input)
  if (!result) throw invalid('reference')
  return MapsResolution.parse(result)
}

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

const invalid = (path: string) => new Fault('invalid_request', { fields: [{ path, issue: 'invalid' }] })
const same = (a: MapsIdentity, b: MapsIdentity) =>
  a.cid !== null && b.cid !== null ? a.cid === b.cid : a.placeId !== null && a.placeId === b.placeId

export async function saveBusinessReference(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  raw: SaveBusinessReference,
) {
  const input = SaveBusinessReference.parse(raw)
  const details = await resolveBusinessReference(db, actor, site, input.reference)
  if (details.kind !== 'identity') throw invalid('reference')
  const identity = { cid: details.cid, placeId: details.placeId }
  const name = input.name ?? details.name
  if (!name) throw invalid('name')
  return moduleCommand('keywords', db, actor, site, async (tx, s) => {
    const { position } = details
    const refused = await localBusinesses.change(tx, s, {
      action: 'save',
      ...identity,
      name,
      address: input.address ?? null,
      position,
    })
    if (refused) throw new Fault(refused)
    const saved = (await localBusinesses.read(tx, s)).items.find((item) => same(item, identity))
    if (!saved) throw new Fault('internal_error')
    return saved
  })
}

export function editBusiness(db: Database, actor: Principal, site: WorkspaceId, raw: EditBusiness) {
  const { id, version, name, address } = EditBusiness.parse(raw)
  return moduleCommand('keywords', db, actor, site, async (tx, s) => {
    const find = async () => (await localBusinesses.read(tx, s)).items.find((item) => item.id === id)
    const item = await find()
    if (!item) throw new Fault('not_found')
    if (item.version !== version) throw new Fault('conflict')
    const refused = await localBusinesses.change(tx, s, {
      action: 'save',
      cid: item.cid,
      placeId: item.placeId,
      name: name ?? item.name,
      address: address ?? item.address,
      position: item.position,
    })
    if (refused) throw new Fault(refused)
    return (await find()) ?? item
  })
}

export function lastAreaRun(
  db: Database,
  actor: Principal,
  site: WorkspaceId,
  schedule: AreaScheduleId,
) {
  return moduleQuery('keywords', db, actor, site, AreaRunReport, async (tx, s) => {
    if (!(await areaSchedules.manages(tx, s))) throw new Fault('forbidden')
    const report = await localBusinesses.lastRun(tx, s, schedule)
    if (!report) throw new Fault('not_found')
    return report
  })
}
