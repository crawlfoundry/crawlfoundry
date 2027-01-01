import { z } from 'zod'
import { WorkspaceId } from './access.ts'
import {
  Phrase,
  Description,
  SavedViewId,
  ListName,
  SavedViewName,
  KeywordStatus,
  TagName,
  PageSize,
  savedViewLimit,
  Device,
  Market,
  Origin,
  Criterion,
  PositionBand,
  MatrixAxis,
  time,
  FilterFields,
} from './keyword-filters.ts'

// How a person looks at the keyword database, and the views they saved.
export const ViewMode = z.enum(['table', 'matrix', 'kanban'])
export type ViewMode = z.infer<typeof ViewMode>
export const ViewColumns = z.enum(['standard', 'potenzial', 'ranking'])
export type ViewColumns = z.infer<typeof ViewColumns>
// Columns a person can show in the keyword table. The keyword itself is always shown.
export const LibraryColumn = z.enum([
  'intent',
  'volume',
  'change',
  'trend',
  'difficulty',
  'cpc',
  'competition',
  'potential',
  'aiRequests',
  'position',
  'movement',
  'ranks',
  'url',
  'status',
  'tags',
  'lists',
  'topic',
  'priority',
  'targetPage',
  'source',
  'quality',
  'measured',
  'market',
  'tracked',
  'created',
  'updated',
])
export type LibraryColumn = z.infer<typeof LibraryColumn>
export const SavedViewState = z.strictObject({
  question: FilterFields.shape.question,
  serp: FilterFields.shape.serp,
  supplier: FilterFields.shape.supplier,
  focus: FilterFields.shape.focus.optional(),
  url: FilterFields.shape.url.optional(),
  text: Phrase.optional(),
  origin: Origin.optional(),
  list: ListName.optional(),
  topic: Description.optional(),
  topicState: FilterFields.shape.topicState.optional(),
  topics: FilterFields.shape.topics,
  intent: FilterFields.shape.intent.optional(),
  intents: FilterFields.shape.intents,
  priority: FilterFields.shape.priority.optional(),
  priorities: FilterFields.shape.priorities,
  positionBand: PositionBand.optional(),
  market: Market.shape.market.optional(),
  device: Device.optional(),
  language: Market.shape.language.optional(),
  tracked: z.boolean().optional(),
  status: KeywordStatus.optional(),
  tag: TagName.optional(),
  volumeMin: FilterFields.shape.volumeMin,
  volumeMax: FilterFields.shape.volumeMax,
  difficultyMin: FilterFields.shape.difficultyMin,
  difficultyMax: FilterFields.shape.difficultyMax,
  place: FilterFields.shape.place,
  localMin: FilterFields.shape.localMin,
  localMax: FilterFields.shape.localMax,
  localState: FilterFields.shape.localState,
  positionMin: FilterFields.shape.positionMin,
  positionMax: FilterFields.shape.positionMax,
  cpcCurrency: FilterFields.shape.cpcCurrency,
  cpcMin: FilterFields.shape.cpcMin,
  cpcMax: FilterFields.shape.cpcMax,
  potentialMin: FilterFields.shape.potentialMin,
  potentialMax: FilterFields.shape.potentialMax,
  momentumMin: FilterFields.shape.momentumMin,
  momentumMax: FilterFields.shape.momentumMax,
  competitionMin: FilterFields.shape.competitionMin,
  competitionMax: FilterFields.shape.competitionMax,
  aiRequestsMin: FilterFields.shape.aiRequestsMin,
  aiRequestsMax: FilterFields.shape.aiRequestsMax,
  order: Criterion,
  desc: z.boolean(),
  columns: ViewColumns,
  // Chosen columns in their order. Older views carry only the preset in columns.
  visible: z
    .array(LibraryColumn)
    .max(LibraryColumn.options.length)
    .refine((v) => new Set(v).size === v.length)
    .optional(),
  size: PageSize.optional(),
  mode: ViewMode.optional(),
  axis: MatrixAxis.optional(),
})
export type SavedViewState = z.infer<typeof SavedViewState>
export const SavedView = z.strictObject({
  id: SavedViewId,
  name: SavedViewName,
  state: SavedViewState,
  createdAt: time,
  updatedAt: time,
})
export type SavedView = z.infer<typeof SavedView>
export const SavedViews = z.strictObject({
  workspaceId: WorkspaceId,
  views: z.array(SavedView).max(savedViewLimit),
})
export type SavedViews = z.infer<typeof SavedViews>
export const SaveViewInput = z.strictObject({
  name: SavedViewName,
  state: SavedViewState,
})
export type SaveViewInput = z.infer<typeof SaveViewInput>
export const SavedViewMutationResult = z.strictObject({
  workspaceId: WorkspaceId,
  view: SavedView,
})
export type SavedViewMutationResult = z.infer<typeof SavedViewMutationResult>
export const DeleteSavedViewResult = z.strictObject({
  workspaceId: WorkspaceId,
  id: SavedViewId,
  deleted: z.boolean(),
})
export type DeleteSavedViewResult = z.infer<typeof DeleteSavedViewResult>
