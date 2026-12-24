import type { hc } from 'hono/client'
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
import { AnswerExport, type AnswerExportQuery } from '@crawlfoundry/contracts/visibility-export'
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
    adoptRivals: (json: AdoptRivals, signal?: AbortSignal) =>
      read(records['visibility-rivals'].$post({ param, json }, cancel(signal)), AdoptedRivals),
  }
}
