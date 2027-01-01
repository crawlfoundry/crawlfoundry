import type { hc } from 'hono/client'
import type { z } from 'zod'
import type { DocumentApi } from '@crawlfoundry/server/documents'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  AnswerDetail,
  AnswerExport,
  BrandReport,
  NamedRival,
  NamedRivals,
  OwnBrand,
  QuestionBatchResult,
  TopicChange,
  TopicsMarked,
  TopicUndone,
  type AnswerExportQuery,
  type AssignTopic,
  type MarkTopics,
  type MoveTopics,
  type QuestionBatch,
  type RivalNames,
  type SaveOwnBrand,
  type TopicUndo,
} from '@crawlfoundry/contracts/visibility-export'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import { KeywordsWatched, type FromKeywords } from '@crawlfoundry/contracts/agent/ai-visibility'
import {
  MeasuredQuestions,
  MeasuredQuestionsQuery,
  MeasuredSource,
  MeasuredSources,
  MeasuredSourcesExport,
  MeasuredSourcesExportQuery,
  MeasuredSourcesQuery,
  MeasuredTopics,
  MeasurementStopState,
  type MeasuredSourceQuery,
  type MeasuredTopicsQuery,
  type MeasurementStop,
} from '@crawlfoundry/contracts/visibility-measured'
import {
  AdoptedRivals,
  AssistantDefaults,
  Measurements,
  VisibilitySummary,
  type AdoptRivals,
  type AssistantChoice,
  type MeasurementQuery,
  type VisibilitySummaryQuery,
} from '@crawlfoundry/contracts/visibility-summary'
import { read, write } from './api-response.ts'

type Records = ReturnType<typeof hc<DocumentApi>>['api']['v1']['workspaces'][':workspaceId']['documents']
const cancel = (signal?: AbortSignal) => (signal ? { init: { signal } } : {})

// The measurements of the AI assistants, what they show and the files made of them.
export function visibilityClient(records: Records, param: { workspaceId: WorkspaceId }) {
  return {
    measurements: (json: MeasurementQuery, signal: AbortSignal) =>
      read(records['visibility-measurements'].$post({ param, json }, cancel(signal)), Measurements),
    measuredQuestions: (json: MeasuredQuestionsQuery, signal: AbortSignal) =>
      read(
        records['visibility-measured-questions'].$post(
          { param, json: MeasuredQuestionsQuery.parse(json) },
          cancel(signal),
        ),
        MeasuredQuestions,
      ),
    changeQuestions: (json: QuestionBatch) =>
      write(records['visibility-questions'].$post({ param, json }), QuestionBatchResult),
    // Watches saved keywords that are questions, and names what that means for the schedules.
    watchKeywords: (json: FromKeywords) =>
      write(records['visibility-from-keywords'].$post({ param, json }), KeywordsWatched),
    measuredTopics: (json: MeasuredTopicsQuery, signal: AbortSignal) =>
      read(records['visibility-measured-topics'].$post({ param, json }, cancel(signal)), MeasuredTopics),
    measuredSources: (json: MeasuredSourcesQuery, signal: AbortSignal) =>
      read(
        records['visibility-measured-sources'].$post(
          { param, json: MeasuredSourcesQuery.parse(json) },
          cancel(signal),
        ),
        MeasuredSources,
      ),
    measuredSource: (json: MeasuredSourceQuery, signal: AbortSignal) =>
      read(records['visibility-measured-source'].$post({ param, json }, cancel(signal)), MeasuredSource),
    exportSources: (json: MeasuredSourcesExportQuery, signal?: AbortSignal) =>
      read(
        records['visibility-measured-source-export'].$post(
          { param, json: MeasuredSourcesExportQuery.parse(json) },
          cancel(signal),
        ),
        MeasuredSourcesExport,
      ),
    stopMeasurement: (json: MeasurementStop, signal?: AbortSignal) =>
      read(
        records['visibility-measurement-stop'].$post({ param, json }, cancel(signal)),
        MeasurementStopState,
      ),
    // Without a choice it only reads.
    assistantDefaults: (json: Partial<z.infer<typeof AssistantChoice>>, signal?: AbortSignal) =>
      read(
        records['visibility-defaults'].$post({ param, json }, cancel(signal)),
        AssistantDefaults,
        Object.keys(json).length > 0,
      ),
    visibilitySummary: (json: VisibilitySummaryQuery, signal: AbortSignal) =>
      read(
        records['visibility-summary'].$post({ param, json }, { init: { signal } }),
        VisibilitySummary,
      ),
    answerDetail: (id: DocumentId, signal: AbortSignal) =>
      read(records['visibility-answer'].$post({ param, json: { id } }, cancel(signal)), AnswerDetail),
    brandReport: (brand: string, signal: AbortSignal) =>
      read(
        records['visibility-brand-report'].$post({ param, json: { brand } }, cancel(signal)),
        BrandReport,
      ),
    exportAnswers: (json: AnswerExportQuery, signal?: AbortSignal) =>
      read(records['visibility-answer-export'].$post({ param, json }, cancel(signal)), AnswerExport),
    moveTopics: (json: MoveTopics) =>
      write(records['visibility-topic-move'].$post({ param, json }), TopicChange),
    markTopics: (json: MarkTopics) =>
      write(records['visibility-topic-mark'].$post({ param, json }), TopicsMarked),
    assignTopic: (json: AssignTopic) =>
      write(records['visibility-topic-assign'].$post({ param, json }), QuestionBatchResult),
    undoTopics: (json: TopicUndo) =>
      write(records['visibility-topic-undo'].$post({ param, json }), TopicUndone),
    ownBrand: (signal: AbortSignal) =>
      read(records['visibility-brand'].$post({ param, json: {} }, cancel(signal)), OwnBrand),
    saveOwnBrand: (json: SaveOwnBrand) =>
      write(records['visibility-brand-save'].$post({ param, json }), OwnBrand),
    rivalNames: (signal: AbortSignal) =>
      read(records['visibility-rival-names'].$post({ param, json: {} }, cancel(signal)), NamedRivals),
    nameRival: (json: RivalNames) =>
      write(records['visibility-rival-rename'].$post({ param, json }), NamedRival),
    adoptRivals: (json: AdoptRivals, signal?: AbortSignal) =>
      read(records['visibility-rivals'].$post({ param, json }, cancel(signal)), AdoptedRivals),
  }
}
