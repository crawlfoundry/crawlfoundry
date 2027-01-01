import { hc } from 'hono/client'
import {
  type CreateListInput,
  DeleteListResult,
  DeleteSavedViewResult,
  KeywordLists,
  type ListId,
  ListMutationResult,
  type SavedViewId,
  SavedViewMutationResult,
  SavedViews,
  type SaveViewInput,
  type UpdateListInput,
  type CreateTagInput,
  DeleteTagResult,
  KeywordTags,
  KeywordStages,
  type SaveStagesInput,
  type TagId,
  TagMutationResult,
  type UpdateTagInput,
} from '@crawlfoundry/contracts/keywords'
import type { KeywordApi } from '@crawlfoundry/server/keywords'
import { read, write } from './api-response.ts'

// The lists, saved views, stages and tags that put the keywords of a website in order.
export function keywordGroupsClient(headers: Record<string, string>, param: { workspaceId: string }) {
  const { workspaceId } = param
  const terms = hc<KeywordApi>('/', { headers }).api.v1.workspaces[':workspaceId'].keywords
  return {
    keywordLists: (signal: AbortSignal) =>
      read(terms.lists.$get({ param }, { init: { signal } }), KeywordLists),
    createKeywordList: (json: CreateListInput) =>
      write(terms.lists.$post({ param, json }), ListMutationResult),
    updateKeywordList: (listId: ListId, json: UpdateListInput) =>
      write(terms.lists[':listId'].$patch({ param: { workspaceId, listId }, json }), ListMutationResult),
    deleteKeywordList: (listId: ListId) =>
      write(terms.lists[':listId'].$delete({ param: { workspaceId, listId } }), DeleteListResult),
    keywordViews: (signal: AbortSignal) =>
      read(terms.views.$get({ param }, { init: { signal } }), SavedViews),
    createKeywordView: (json: SaveViewInput) =>
      write(terms.views.$post({ param, json }), SavedViewMutationResult),
    updateKeywordView: (viewId: SavedViewId, json: SaveViewInput) =>
      write(
        terms.views[':viewId'].$patch({ param: { workspaceId, viewId }, json }),
        SavedViewMutationResult,
      ),
    deleteKeywordView: (viewId: SavedViewId) =>
      write(terms.views[':viewId'].$delete({ param: { workspaceId, viewId } }), DeleteSavedViewResult),
    keywordStages: (signal: AbortSignal) =>
      read(terms.stages.$get({ param }, { init: { signal } }), KeywordStages),
    saveKeywordStages: (json: SaveStagesInput) =>
      write(
        terms.stages.$put({ param, json: { stages: json.stages, moves: json.moves ?? [] } }),
        KeywordStages,
      ),
    keywordTags: (signal: AbortSignal) =>
      read(terms.tags.$get({ param }, { init: { signal } }), KeywordTags),
    createKeywordTag: (json: CreateTagInput) =>
      write(terms.tags.$post({ param, json }), TagMutationResult),
    updateKeywordTag: (tagId: TagId, json: UpdateTagInput) =>
      write(terms.tags[':tagId'].$patch({ param: { workspaceId, tagId }, json }), TagMutationResult),
    deleteKeywordTag: (tagId: TagId) =>
      write(terms.tags[':tagId'].$delete({ param: { workspaceId, tagId } }), DeleteTagResult),
  }
}
