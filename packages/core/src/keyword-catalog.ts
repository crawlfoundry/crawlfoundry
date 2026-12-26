import {
  CreateTagInput,
  KeywordStages,
  SaveStagesInput,
  DeleteTagResult,
  KeywordId,
  KeywordScatter,
  KeywordScatterQuery,
  KeywordSpread,
  KeywordSpreadQuery,
  KeywordTags,
  ListPreview,
  ListPreviewQuery,
  SerpMoves,
  SerpMovesQuery,
  TagId,
  TagMutationResult,
  UpdateTagInput,
} from '@crawlfoundry/contracts/keywords'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  keywords,
  changed,
  modules,
  settings,
  trash,
  type Database,
  type Principal,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { moduleCommand, moduleQuery } from './modules.ts'

// Tag catalog, smart-list preview, opportunity matrix and page-1 movements of
// the keyword database. Reads need the keywords module, changes editing rights.
export function keywordTags(db: Database, actor: Principal, id: WorkspaceId) {
  return moduleQuery('keywords', db, actor, id, KeywordTags, async (tx, s) => ({
    workspaceId: s.site,
    tags: await keywords.tags(tx, s),
  }))
}
export function createKeywordTag(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  input: CreateTagInput,
) {
  const req = CreateTagInput.parse(input)
  return moduleCommand('keywords', db, actor, id, async (tx, s) => {
    await modules.ensure(tx, s, 'keywords')
    const created = await keywords.createTag(tx, s, req, Date.now())
    if (created.status === 'limit_reached') throw new Fault('limit_reached')
    if (created.status === 'conflict') throw new Fault('duplicate')
    await changed(tx, s.site)
    return TagMutationResult.parse({ workspaceId: s.site, tag: created.tag })
  })
}
export function updateKeywordTag(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  tag: TagId,
  input: UpdateTagInput,
) {
  const tagId = TagId.parse(tag)
  const req = UpdateTagInput.parse(input)
  return moduleCommand('keywords', db, actor, id, async (tx, s) => {
    await modules.ensure(tx, s, 'keywords')
    const updated = await keywords.updateTag(tx, s, tagId, req, Date.now())
    if (updated.status === 'not_found') throw new Fault('not_found')
    if (updated.status === 'conflict') throw new Fault('duplicate')
    await changed(tx, s.site)
    return TagMutationResult.parse({ workspaceId: s.site, tag: updated.tag })
  })
}
export function deleteKeywordTag(db: Database, actor: Principal, id: WorkspaceId, tag: TagId) {
  const tagId = TagId.parse(tag)
  return moduleCommand('keywords', db, actor, id, async (tx, s) => {
    if (!(await settings.preferences(tx, s)).canManage) throw new Fault('forbidden')
    await modules.ensure(tx, s, 'keywords')
    // Into the trash with the keywords that carry it (keyword_group_trash.sql).
    const entry = await trash.put(tx, s, 'keywords.tag', tagId)
    if ('error' in entry) throw new Fault(entry.error)
    return DeleteTagResult.parse({ workspaceId: s.site, id: tagId, deleted: true })
  })
}
// Board columns of the website with the number of keywords in each.
export function keywordStages(db: Database, actor: Principal, id: WorkspaceId) {
  return moduleQuery('keywords', db, actor, id, KeywordStages, async (tx, s) => {
    const counts = await keywords.stageCounts(tx, s)
    return {
      workspaceId: s.site,
      stages: (await keywords.stages(tx, s)).map((stage) => ({
        ...stage,
        count: counts.get(stage.key) ?? 0,
      })),
    }
  })
}
export function saveKeywordStages(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  input: SaveStagesInput,
) {
  const req = SaveStagesInput.parse(input)
  return moduleCommand('keywords', db, actor, id, async (tx, s) => {
    await modules.ensure(tx, s, 'keywords')
    const saved = await keywords.saveStages(tx, s, req, Date.now())
    if (saved.status === 'not_found') throw new Fault('not_found')
    if (saved.status === 'invalid') throw new Fault('invalid_request')
    await changed(tx, s.site)
    const counts = await keywords.stageCounts(tx, s)
    return KeywordStages.parse({
      workspaceId: s.site,
      stages: (await keywords.stages(tx, s)).map((stage) => ({
        ...stage,
        count: counts.get(stage.key) ?? 0,
      })),
    })
  })
}
export function previewKeywordList(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  input: ListPreviewQuery,
) {
  const { rules } = ListPreviewQuery.parse(input)
  return moduleQuery('keywords', db, actor, id, ListPreview, (tx, s) =>
    keywords.previewList(tx, s, rules),
  )
}
export function keywordScatter(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  input: KeywordScatterQuery,
) {
  const query = KeywordScatterQuery.parse(input)
  return moduleQuery('keywords', db, actor, id, KeywordScatter, (tx, s) =>
    keywords.scatter(tx, s, query),
  )
}
export function keywordSpread(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  input: KeywordSpreadQuery,
) {
  const query = KeywordSpreadQuery.parse(input)
  return moduleQuery('keywords', db, actor, id, KeywordSpread, (tx, s) => keywords.spread(tx, s, query))
}
export function keywordSerpMoves(
  db: Database,
  actor: Principal,
  id: WorkspaceId,
  input: { id: KeywordId },
) {
  const keyword = KeywordId.parse(SerpMovesQuery.parse(input).id)
  return moduleQuery('keywords', db, actor, id, SerpMoves, async (tx, s) => {
    const [entry] = await keywords.selected(tx, s, [keyword])
    if (!entry) return undefined
    return { workspaceId: s.site, keywordId: keyword, ...(await keywords.serpMoves(tx, s, keyword)) }
  })
}
