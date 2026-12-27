import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { ApplyGlobalResponse } from 'hono/client'
import { z } from 'zod'
import { WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  CompanyAnalysis,
  CompanyBrief,
  CompanyBriefQuery,
  CompanyBriefText,
  CompanyConfirmed,
  CompanyDecided,
  CompanyOverview,
  ConfirmCompanyBrief,
  DecideCompany,
  WriteCompanyBrief,
} from '@crawlfoundry/contracts/company'
import {
  AnalysisInput,
  AnalysisLookup,
  AnalysisPreview,
  AnalysisStatus,
  CancelAnalysis,
  StartAnalysis,
  AddStatement,
  ProposeStatements,
  ProposedStatements,
  ReviewStatements,
  ReviewedStatements,
  Statement,
  StatementQuery,
  Statements,
} from '@crawlfoundry/contracts/website-knowledge'
import {
  type analysisService,
  analysisStatus,
  addStatement,
  listStatements,
  proposeStatements,
  reviewStatements,
} from '@crawlfoundry/core/website-knowledge'
import { Fault } from '@crawlfoundry/core'
import { beginCompanyAnalysis, companyOverview, decideCompany } from '@crawlfoundry/core/company'
import type { CompanyBriefs } from '@crawlfoundry/core/company-brief'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

// The company profile between strategist and person. Signed-in browser
// sessions only. An agent, API key or MCP client can never confirm it.
export function companyRoutes(
  { actor, db }: Services,
  briefs: CompanyBriefs,
  analysis: ReturnType<typeof analysisService>,
) {
  const site = (raw: string | undefined) => input(WorkspaceId, raw)
  return (
    new Hono()
      .basePath('/api/v1/workspaces/:workspaceId/company')
      .use('*', async (c, next) => {
        if (new URL(c.req.url).search) throw new Fault('invalid_request')
        if (
          c.req.header('Authorization') ||
          !c.req.header('X-Crawl-Session') ||
          !c.req.header('X-Crawl-Access')
        )
          throw new Fault('forbidden')
        await next()
      })
      .get('/', async (c) =>
        respond(
          c,
          CompanyOverview,
          await companyOverview(db, await actor(c.req.raw), site(c.req.param('workspaceId'))),
          200,
        ),
      )
      .post(
        '/analysis',
        validator('json', (raw) => input(z.strictObject({}), raw)),
        async (c) =>
          respond(
            c,
            CompanyAnalysis,
            await beginCompanyAnalysis(db, await actor(c.req.raw), site(c.req.param('workspaceId'))),
            200,
          ),
      )
      .post(
        '/decision',
        validator('json', (raw) => input(DecideCompany, raw)),
        async (c) =>
          respond(
            c,
            CompanyDecided,
            await decideCompany(
              db,
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/statements',
        validator('json', (raw) => input(StatementQuery, raw)),
        async (c) =>
          respond(
            c,
            Statements,
            await listStatements(
              db,
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/statements/add',
        validator('json', (raw) => input(AddStatement, raw)),
        async (c) =>
          respond(
            c,
            Statement,
            await addStatement(
              db,
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/statements/propose',
        validator('json', (raw) => input(ProposeStatements, raw)),
        async (c) =>
          respond(
            c,
            ProposedStatements,
            await proposeStatements(
              db,
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/statements/review',
        validator('json', (raw) => input(ReviewStatements, raw)),
        async (c) =>
          respond(
            c,
            ReviewedStatements,
            await reviewStatements(
              db,
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/website/preview',
        validator('json', (raw) => input(AnalysisInput, raw)),
        async (c) =>
          respond(
            c,
            AnalysisPreview,
            await analysis.preview(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/website/start',
        validator('json', (raw) => input(StartAnalysis, raw)),
        async (c) =>
          respond(
            c,
            AnalysisStatus,
            await analysis.start(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/website/status',
        validator('json', (raw) => input(AnalysisLookup, raw)),
        async (c) =>
          respond(
            c,
            AnalysisStatus,
            await analysisStatus(
              db,
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/website/cancel',
        validator('json', (raw) => input(CancelAnalysis, raw)),
        async (c) =>
          respond(
            c,
            AnalysisStatus,
            await analysis.cancel(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      // The text of the setup. Only /brief/text can cost something.
      .post(
        '/brief',
        validator('json', (raw) => input(CompanyBriefQuery, raw)),
        async (c) =>
          respond(
            c,
            CompanyBrief,
            await briefs.read(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/brief/text',
        validator('json', (raw) => input(WriteCompanyBrief, raw)),
        async (c) =>
          respond(
            c,
            CompanyBriefText,
            await briefs.write(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/profile',
        validator('json', (raw) => input(ConfirmCompanyBrief, raw)),
        async (c) =>
          respond(
            c,
            CompanyConfirmed,
            await briefs.confirm(
              await actor(c.req.raw),
              site(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
  )
}
type Routes = ReturnType<typeof companyRoutes>
export type CompanyApi = ApplyGlobalResponse<Routes, { [S in FailureStatus]: { json: Problem } }>
