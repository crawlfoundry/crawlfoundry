import type { hc } from 'hono/client'
import type { z } from 'zod'
import type { DocumentApi } from '@crawlfoundry/server/documents'
import type { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  CitationDetail,
  CitationDetailQuery,
  CitationExport,
  CitationExportQuery,
  CitationQuery,
  VisibilityCitations,
} from '@crawlfoundry/contracts/visibility-citations'
import {
  AnswerChanges,
  AnswerDetail,
  AnswerExport,
  AnswerHistory,
  AnswerHistoryQuery,
  AnswerResults,
  BrandReport,
  NamedRival,
  NamedRivals,
  OwnBrand,
  QuestionBatchResult,
  ShareQuery,
  TopicChange,
  TopicFigures,
  TopicQuery,
  TopicsMarked,
  TopicUndone,
  VoiceCourse,
  type AnswerExportQuery,
  type AssignTopic,
  type ChangeQuery,
  type MarkTopics,
  type MoveTopics,
  type ResultQuery,
  type RivalNames,
  type SaveOwnBrand,
  type TopicUndo,
} from '@crawlfoundry/contracts/visibility-export'
import type { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  AdoptedRivals,
  VisibilitySummary,
  type AdoptRivals,
  type VisibilitySummaryQuery,
} from '@crawlfoundry/contracts/visibility-summary'
import { read } from './api-response.ts'

type Records = ReturnType<typeof hc<DocumentApi>>['api']['v1']['workspaces'][':workspaceId']['documents']
const cancel = (signal?: AbortSignal) => (signal ? { init: { signal } } : {})

// The counted period, the citations of AI answers and the files made of them.
export function visibilityClient(records: Records, param: { workspaceId: WorkspaceId }) {
  return {
    visibilitySummary: (json: VisibilitySummaryQuery, signal: AbortSignal) =>
      read(
        records['visibility-summary'].$post({ param, json }, { init: { signal } }),
        VisibilitySummary,
      ),
    answerResults: (json: ResultQuery, signal: AbortSignal) =>
      read(records['visibility-results'].$post({ param, json }, cancel(signal)), AnswerResults),
    answerChanges: (json: ChangeQuery, signal: AbortSignal) =>
      read(records['visibility-changes'].$post({ param, json }, cancel(signal)), AnswerChanges),
    answerDetail: (id: DocumentId, signal: AbortSignal) =>
      read(records['visibility-answer'].$post({ param, json: { id } }, cancel(signal)), AnswerDetail),
    answerHistory: (json: z.input<typeof AnswerHistoryQuery>, signal: AbortSignal) =>
      read(
        records['visibility-history'].$post(
          { param, json: AnswerHistoryQuery.parse(json) },
          cancel(signal),
        ),
        AnswerHistory,
      ),
    brandReport: (brand: string, signal: AbortSignal) =>
      read(
        records['visibility-brand-report'].$post({ param, json: { brand } }, cancel(signal)),
        BrandReport,
      ),
    citations: (json: CitationQuery, signal?: AbortSignal) =>
      read(
        records['visibility-citations'].$post(
          { param, json: CitationQuery.parse(json) },
          cancel(signal),
        ),
        VisibilityCitations,
      ),
    citation: (json: CitationDetailQuery, signal?: AbortSignal) =>
      read(
        records['visibility-citation'].$post(
          { param, json: CitationDetailQuery.parse(json) },
          cancel(signal),
        ),
        CitationDetail,
      ),
    exportCitations: (json: CitationExportQuery, signal?: AbortSignal) =>
      read(
        records['visibility-citation-export'].$post(
          { param, json: CitationExportQuery.parse(json) },
          cancel(signal),
        ),
        CitationExport,
      ),
    exportAnswers: (json: AnswerExportQuery, signal?: AbortSignal) =>
      read(records['visibility-answer-export'].$post({ param, json }, cancel(signal)), AnswerExport),
    topicFigures: (json: TopicQuery, signal: AbortSignal) =>
      read(
        records['visibility-topics'].$post({ param, json: TopicQuery.parse(json) }, cancel(signal)),
        TopicFigures,
      ),
    voiceCourse: (json: ShareQuery, signal: AbortSignal) =>
      read(
        records['visibility-voice'].$post({ param, json: ShareQuery.parse(json) }, cancel(signal)),
        VoiceCourse,
      ),
    moveTopics: (json: MoveTopics) =>
      read(records['visibility-topic-move'].$post({ param, json }), TopicChange),
    markTopics: (json: MarkTopics) =>
      read(records['visibility-topic-mark'].$post({ param, json }), TopicsMarked),
    assignTopic: (json: AssignTopic) =>
      read(records['visibility-topic-assign'].$post({ param, json }), QuestionBatchResult),
    undoTopics: (json: TopicUndo) =>
      read(records['visibility-topic-undo'].$post({ param, json }), TopicUndone),
    ownBrand: (signal: AbortSignal) =>
      read(records['visibility-brand'].$post({ param, json: {} }, cancel(signal)), OwnBrand),
    saveOwnBrand: (json: SaveOwnBrand) =>
      read(records['visibility-brand-save'].$post({ param, json }), OwnBrand),
    rivalNames: (signal: AbortSignal) =>
      read(records['visibility-rival-names'].$post({ param, json: {} }, cancel(signal)), NamedRivals),
    nameRival: (json: RivalNames) =>
      read(records['visibility-rival-rename'].$post({ param, json }), NamedRival),
    adoptRivals: (json: AdoptRivals, signal?: AbortSignal) =>
      read(records['visibility-rivals'].$post({ param, json }, cancel(signal)), AdoptedRivals),
  }
}
