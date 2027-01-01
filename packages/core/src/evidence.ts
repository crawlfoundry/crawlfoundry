import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { AuditInput } from '@crawlfoundry/contracts/audit'
import { lossEvidence } from '@crawlfoundry/contracts/content-signals'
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
import { TaskSuggestion } from '@crawlfoundry/contracts/task-work'
import { z } from 'zod'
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
import { previewOf, suggestionWords } from './suggestion-words.ts'
import { isDeepStrictEqual } from 'node:util'
import { recommendations } from './action-evidence.ts'
import { localeOf } from './market-access.ts'
import { keywordView } from './keyword-orders.ts'
import { moduleCommand, moduleQuery } from './modules.ts'

import { selected } from './selected-work.ts'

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
  if (!coverage || !lossEvidence(coverage, command.selection.group, command.selection.index))
    throw new Fault('conflict')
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
  const { refs } = CreateDataWork.parse(input)
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const site = WorkspaceId.parse(workspace)
  const view = keywordView(db)
  if (!refs)
    return moduleQuery('agents', view, actor, site, DataWorkList, async (tx, s) => {
      if (!s.writable) throw new Fault('forbidden')
      const language = await localeOf(tx, s)
      const suggestions = (await recommendations(tx, s)).map((item) => previewOf(item, language))
      return { ...(await evidence.dataWork(tx, s)), created: 0, suggestions }
    })
  const chosen = await moduleQuery(
    'agents',
    view,
    actor,
    site,
    z.array(TaskSuggestion),
    async (tx, s) => {
      if (!s.writable) throw new Fault('forbidden')
      return (await recommendations(tx, s)).filter((item) => refs.includes(item.ref))
    },
  )
  if (chosen.length !== refs.length) throw new Fault('conflict')
  const words: { ref: string; body: taskWork.TaskWords }[] = []
  for (const item of chosen)
    words.push({
      ref: item.ref,
      body: await suggestionWords(view, actor, { rankings: actor, search: actor }, site, item),
    })
  return moduleCommand('agents', view, actor, site, async (tx, s) => {
    const current = (await recommendations(tx, s)).filter((item) => refs.includes(item.ref))
    if (!isDeepStrictEqual(current, chosen)) throw new Fault('conflict')
    const created = await evidence.deriveData(tx, s, refs)
    if (created !== refs.length) throw new Fault('conflict')
    for (const { ref, body } of words)
      if (!(await taskWork.describe(tx, s, { ref }, body))) throw new Fault('conflict')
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
  return workspaceCommand(keywordView(db), actor, workspaceId, async (tx, s) => {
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
