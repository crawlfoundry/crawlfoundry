import { FromKeywords, KeywordsWatched } from '@crawlfoundry/contracts/agent/ai-visibility'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  MeasuredQuestions,
  MeasuredQuestionsQuery,
  MeasuredSource,
  MeasuredSourceQuery,
  MeasuredSources,
  MeasuredSourcesExport,
  MeasuredSourcesExportQuery,
  MeasuredSourcesQuery,
  MeasuredTopics,
  MeasuredTopicsQuery,
  MeasurementStop,
  MeasurementStopState,
} from '@crawlfoundry/contracts/visibility-measured'
import { QuestionBatch, QuestionBatchResult } from '@crawlfoundry/contracts/visibility-export'
import {
  changeQuestions,
  watchKeywords,
  exportMeasuredSources,
  readMeasuredQuestions,
  readMeasuredSource,
  readMeasuredSources,
  readMeasuredTopics,
  stopMeasurement,
} from '@crawlfoundry/core'
import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { Services } from '../services.ts'
import { input, respond } from '../transport.ts'

// Questions, topics and sources over all assistants. Part of the routes in documents.ts.
export const measuredRoutes = ({ db, actor }: Services) =>
  new Hono()
    .post(
      '/visibility-measured-questions',
      validator('json', (raw) => input(MeasuredQuestionsQuery, raw)),
      async (c) =>
        respond(
          c,
          MeasuredQuestions,
          await readMeasuredQuestions(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/visibility-from-keywords',
      validator('json', (raw) => input(FromKeywords, raw)),
      async (c) =>
        respond(
          c,
          KeywordsWatched,
          await watchKeywords(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/visibility-questions',
      validator('json', (raw) => input(QuestionBatch, raw)),
      async (c) =>
        respond(
          c,
          QuestionBatchResult,
          await changeQuestions(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/visibility-measured-topics',
      validator('json', (raw) => input(MeasuredTopicsQuery, raw)),
      async (c) =>
        respond(
          c,
          MeasuredTopics,
          await readMeasuredTopics(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/visibility-measurement-stop',
      validator('json', (raw) => input(MeasurementStop, raw)),
      async (c) =>
        respond(
          c,
          MeasurementStopState,
          await stopMeasurement(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/visibility-measured-sources',
      validator('json', (raw) => input(MeasuredSourcesQuery, raw)),
      async (c) =>
        respond(
          c,
          MeasuredSources,
          await readMeasuredSources(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/visibility-measured-source',
      validator('json', (raw) => input(MeasuredSourceQuery, raw)),
      async (c) =>
        respond(
          c,
          MeasuredSource,
          await readMeasuredSource(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
    .post(
      '/visibility-measured-source-export',
      validator('json', (raw) => input(MeasuredSourcesExportQuery, raw)),
      async (c) =>
        respond(
          c,
          MeasuredSourcesExport,
          await exportMeasuredSources(
            db,
            await actor(c.req.raw),
            input(WorkspaceId, c.req.param('workspaceId')),
            c.req.valid('json'),
          ),
          200,
        ),
    )
