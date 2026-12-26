import { WorkspaceId, PackageId } from '@crawlfoundry/contracts/access'
import { AuditInput } from '@crawlfoundry/contracts/audit'
import { comparableClicks } from '@crawlfoundry/contracts/content-signals'
import {
  ActionList,
  ActionPackage,
  AuditDetails,
  auditDetailPages,
  ChangeExample,
  CreatePackage,
  DecidePackage,
  CreateSearchWork,
  SearchWorkPackage,
  ManageWork,
  WorkTeam,
  PackageTarget,
  WorkList,
  WorkPackage,
  Updated,
  ChangeDataWork,
  CreateDataWork,
  DataWorkList,
  DataWorkPackage,
} from '@crawlfoundry/contracts/evidence'
import type { z } from 'zod'
import {
  auditQueries,
  evidence,
  taskWork,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault, workspaceQuery, workspaceCommand } from './access.ts'
import { findingWords } from './finding-words.ts'
import { suggestionWords, taskSuggestions } from './suggestion-words.ts'
import { partOf } from './person-or-grant.ts'

export function selected(result: Awaited<ReturnType<typeof evidence.create>>) {
  switch (result) {
    case 'not_found':
      throw new Fault('not_found')
    case 'conflict':
      throw new Fault('conflict')
    case 'detail_expired':
      throw new Fault('detail_expired')
    case 'limit_reached':
      throw new Fault('limit_reached')
    default:
      return PackageId.parse(result)
  }
}
export function getAuditDetails(db: Database, actor: Principal, target: AuditInput) {
  const { workspaceId, auditId } = AuditInput.parse(target)
  return workspaceQuery(db, actor, workspaceId, AuditDetails, async (tx, s) => {
    const summary = await auditQueries.summary(tx, s, auditId)
    if (!summary) return undefined
    // Large runs return their first pages in crawl order. pagesChecked tells the reader.
    // The database pages the window itself, so no further rows or findings are read.
    const report = await evidence.detail(tx, s, auditId, { limit: auditDetailPages })
    if (!report) throw new Fault('detail_expired')
    return { summary, ...report }
  })
}
export function workList(db: Database, actor: Principal, workspace: WorkspaceId) {
  return workspaceQuery(db, actor, WorkspaceId.parse(workspace), WorkList, (tx, s) =>
    evidence.list(tx, s),
  )
}
export function actionList(db: Database, actor: Principal, workspace: WorkspaceId) {
  return workspaceQuery(db, actor, WorkspaceId.parse(workspace), ActionList, (tx, s) =>
    evidence.actions(tx, s),
  )
}
export function actionPackage(db: Database, actor: Principal, target: PackageTarget) {
  const { workspaceId, packageId } = PackageTarget.parse(target)
  return workspaceQuery(
    db,
    actor,
    workspaceId,
    ActionPackage,
    async (tx, s) => (await evidence.actions(tx, s, packageId)).packages[0],
  )
}
export function workTeam(db: Database, actor: Principal, workspace: WorkspaceId) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return workspaceQuery(db, actor, WorkspaceId.parse(workspace), WorkTeam, evidence.team)
}
export async function openSearchWork(tx: Tx, s: Scope, command: CreateSearchWork) {
  const id = selected(await evidence.createSearch(tx, s, command))
  const coverage = await evidence.searchCoverage(tx, s, command)
  if (!coverage || !comparableClicks(coverage)) throw new Fault('conflict')
  return id
}
export function createSearchWork(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: CreateSearchWork,
) {
  const command = CreateSearchWork.parse(input)
  return workspaceCommand(db, actor, WorkspaceId.parse(workspace), async (tx, s) => {
    const id = await openSearchWork(tx, s, command)
    return SearchWorkPackage.parse((await evidence.actions(tx, s, id)).packages[0])
  })
}
// Work from stored rankings, keyword gaps and linked pages. Sessions only,
// because the module checks bind to an interactive member.
export function dataWorkList(db: Database, actor: Principal, workspace: WorkspaceId) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return workspaceQuery(db, actor, WorkspaceId.parse(workspace), DataWorkList, (tx, s) =>
    evidence.dataWork(tx, s),
  )
}
export async function createDataWork(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: z.input<typeof CreateDataWork>,
) {
  CreateDataWork.parse(input)
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const site = WorkspaceId.parse(workspace)
  // Without the Action Center there is nobody to read the words.
  const found = await partOf(actor, (as) => taskSuggestions(db, as, site))
  const words: { ref: string; body: taskWork.TaskWords }[] = []
  for (const item of Array.isArray(found) ? found : [])
    words.push({
      ref: item.ref,
      body: await suggestionWords(db, actor, { rankings: actor, search: actor }, site, item),
    })
  return workspaceCommand(db, actor, site, async (tx, s) => {
    const created = await evidence.deriveData(tx, s)
    for (const { ref, body } of words) await taskWork.describe(tx, s, { ref }, body)
    return DataWorkList.parse({ ...(await evidence.dataWork(tx, s)), created })
  })
}
export function changeDataWork(
  db: Database,
  actor: Principal,
  target: PackageTarget,
  input: ChangeDataWork,
) {
  const { workspaceId, packageId } = PackageTarget.parse(target)
  const command = ChangeDataWork.parse(input)
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return workspaceCommand(db, actor, workspaceId, async (tx, s) => {
    const id = selected(await evidence.changeData(tx, s, packageId, command))
    const task = (await evidence.dataWork(tx, s, id)).packages[0]
    if (!task) throw new Fault('not_found')
    return DataWorkPackage.parse(task)
  })
}
export function getPackage(db: Database, actor: Principal, target: PackageTarget) {
  const { workspaceId, packageId } = PackageTarget.parse(target)
  return workspaceQuery(
    db,
    actor,
    workspaceId,
    WorkPackage,
    async (tx, s) => (await evidence.list(tx, s, packageId)).packages[0],
  )
}
export async function createPackage(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: CreatePackage,
) {
  const command = CreatePackage.parse(input)
  const site = WorkspaceId.parse(workspace)
  const words = await findingWords(db, actor, { audit: actor, search: actor }, site, command)
  return workspaceCommand(db, actor, site, async (tx, s) => {
    const id = selected(await evidence.create(tx, s, command))
    await taskWork.describe(tx, s, { task: id }, words)
    return WorkPackage.parse((await evidence.list(tx, s, id)).packages[0])
  })
}
export function decidePackage(
  db: Database,
  actor: Principal,
  target: PackageTarget,
  input: DecidePackage | ManageWork,
) {
  const { workspaceId, packageId } = PackageTarget.parse(target)
  const command = 'decision' in input ? DecidePackage.parse(input) : ManageWork.parse(input)
  return workspaceCommand(db, actor, workspaceId, async (tx, s) => {
    const id = selected(await evidence.changeWork(tx, s, packageId, command))
    return ActionPackage.parse((await evidence.actions(tx, s, id)).packages[0])
  })
}
export function editSample(
  db: Database,
  actor: Principal,
  workspace: WorkspaceId,
  input: ChangeExample,
) {
  const command = ChangeExample.parse(input)
  return workspaceCommand(db, actor, WorkspaceId.parse(workspace), async (tx, s) =>
    Updated.parse(await evidence.edit(tx, s, command)),
  )
}
