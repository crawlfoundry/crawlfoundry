import { Hono } from 'hono'
import type { ApplyGlobalResponse } from 'hono/client'
import { validator } from 'hono/validator'
import { z } from 'zod'
import { OrganizationId, WorkspaceId, type Problem } from '@crawlfoundry/contracts/access'
import {
  AutomationMember,
  AutomationPolicy,
  AutomationPolicyCommand,
  AutomationRunRecord,
  AutomationSchedule,
  AutomationToolKind,
  BulkActionResult,
  BulkScheduleCommand,
  CalendarResponse,
  CreateScheduleInput,
  JobScheduleBackref,
  NotificationId,
  NotificationListResponse,
  NotificationRule,
  NotificationRuleInput,
  RealDate,
  ScheduleId,
  ScheduleListResponse,
  UpdateScheduleInput,
} from '@crawlfoundry/contracts/automation'
import {
  SaveSchedule,
  Schedule,
  SchedulePreview,
  SchedulePreviewInput,
} from '@crawlfoundry/contracts/schedules'
import {
  automationService,
  type MarketLookup,
  type VisibilityLookup,
  type RateLookup,
  scheduleService,
  type VisibilityService,
} from '@crawlfoundry/core'
import type { Services } from '../services.ts'
import { input, respond, type FailureStatus } from '../transport.ts'

const DeletedResult = z.strictObject({ deleted: z.literal(true) })
const MarkedReadResult = z.strictObject({ marked: z.int().nonnegative() })
const MarkReadInput = z.strictObject({ ids: z.array(NotificationId).max(200).optional() })
const JobLinksInput = z.strictObject({ jobIds: z.array(z.uuid()).max(100) })
const JobBackrefResponse = z.strictObject({ backref: JobScheduleBackref.nullable() })
const JobLinksResponse = z.strictObject({
  items: z.array(
    z.strictObject({
      jobId: z.uuid(),
      scheduleId: ScheduleId,
      scheduleName: z.string(),
      toolKind: AutomationToolKind,
    }),
  ),
})
const SaveRulesInput = z.strictObject({ rules: z.array(NotificationRuleInput).max(8) })
const RulesResponse = z.strictObject({ items: z.array(NotificationRule) })
const MembersResponse = z.strictObject({ items: z.array(AutomationMember) })
const OrgQuery = z.object({ organizationId: OrganizationId.optional() })
const NotifOrgQuery = z.object({
  organizationId: OrganizationId.optional(),
  includeRead: z.enum(['true', 'false']).optional(),
})
const NotifWsQuery = z.object({ includeRead: z.enum(['true', 'false']).optional() })
const CalOrgQuery = z.object({
  organizationId: OrganizationId.optional(),
  workspaceId: WorkspaceId.optional(),
  site: z.union([WorkspaceId, z.literal('mine')]).optional(),
  tool: AutomationToolKind.optional(),
  startDate: RealDate.optional(),
})
const CalWsQuery = z.object({
  tool: AutomationToolKind.optional(),
  startDate: RealDate.optional(),
})

export function automationRoutes(
  services: Services,
  getRates?: RateLookup,
  visibilityPrices?: VisibilityService['schedulePrices'],
  getMarket?: MarketLookup,
  getVisibility?: VisibilityLookup,
) {
  const { db, actor } = services
  const service = automationService(db, getRates, visibilityPrices, getMarket, getVisibility)
  const plans = scheduleService(db, { automation: service, getRates, getMarket, getVisibility })
  const siteId = (raw: string) => input(WorkspaceId, raw)
  const schedId = (raw: string) => input(ScheduleId, raw)

  return (
    new Hono()
      .basePath('/api/v1')
      // Every member reads the quota. Only the installation operator changes it.
      .get('/automation/policy', async (c) =>
        respond(c, AutomationPolicy, await service.policy(await actor(c.req.raw)), 200),
      )
      .post(
        '/automation/policy',
        validator('json', (raw) => input(AutomationPolicyCommand, raw)),
        async (c) =>
          respond(
            c,
            AutomationPolicy,
            await service.savePolicy(await actor(c.req.raw), c.req.valid('json')),
            200,
          ),
      )
      .get(
        '/automation/schedules',
        validator('query', (raw) => input(OrgQuery, raw)),
        async (c) => {
          const { organizationId } = c.req.valid('query')
          return respond(
            c,
            ScheduleListResponse,
            await service.listOrganizationSchedules(await actor(c.req.raw), organizationId),
            200,
          )
        },
      )
      .get(
        '/automation/calendar',
        validator('query', (raw) => input(CalOrgQuery, raw)),
        async (c) => {
          const q = c.req.valid('query')
          return respond(
            c,
            CalendarResponse,
            await service.getCalendar(await actor(c.req.raw), {
              ...(q.organizationId ? { organizationId: q.organizationId } : {}),
              ...(q.workspaceId ? { workspaceId: q.workspaceId } : {}),
              ...(q.site ? { siteFilter: q.site } : {}),
              ...(q.tool ? { toolFilter: q.tool } : {}),
              ...(q.startDate ? { startDate: q.startDate } : {}),
            }),
            200,
          )
        },
      )
      .get(
        '/automation/notifications',
        validator('query', (raw) => input(NotifOrgQuery, raw)),
        async (c) => {
          const q = c.req.valid('query')
          return respond(
            c,
            NotificationListResponse,
            await service.listOrganizationNotifications(
              await actor(c.req.raw),
              q.organizationId,
              q.includeRead !== 'false',
            ),
            200,
          )
        },
      )
      .post(
        '/automation/bulk',
        validator('query', (raw) => input(OrgQuery, raw)),
        validator('json', (raw) => input(BulkScheduleCommand, raw)),
        async (c) => {
          const { organizationId } = c.req.valid('query')
          return respond(
            c,
            BulkActionResult,
            await service.bulkOrganizationAction(
              await actor(c.req.raw),
              organizationId,
              c.req.valid('json'),
            ),
            200,
          )
        },
      )
      .get('/workspaces/:workspaceId/automation/schedules', async (c) =>
        respond(
          c,
          ScheduleListResponse,
          await service.listWorkspaceSchedules(
            await actor(c.req.raw),
            siteId(c.req.param('workspaceId')),
          ),
          200,
        ),
      )
      .get('/workspaces/:workspaceId/automation/schedules/:scheduleId', async (c) =>
        respond(
          c,
          AutomationSchedule,
          await service.getSchedule(
            await actor(c.req.raw),
            siteId(c.req.param('workspaceId')),
            schedId(c.req.param('scheduleId')),
          ),
          200,
        ),
      )
      .post(
        '/workspaces/:workspaceId/automation/schedules',
        validator('json', (raw) => input(CreateScheduleInput, raw)),
        async (c) =>
          respond(
            c,
            AutomationSchedule,
            await service.createSchedule(
              await actor(c.req.raw),
              siteId(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/workspaces/:workspaceId/automation/schedules/:scheduleId',
        validator('json', (raw) => input(UpdateScheduleInput, raw)),
        async (c) =>
          respond(
            c,
            AutomationSchedule,
            await service.updateSchedule(
              await actor(c.req.raw),
              siteId(c.req.param('workspaceId')),
              schedId(c.req.param('scheduleId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post('/workspaces/:workspaceId/automation/schedules/:scheduleId/pause', async (c) =>
        respond(
          c,
          AutomationSchedule,
          await service.pauseSchedule(
            await actor(c.req.raw),
            siteId(c.req.param('workspaceId')),
            schedId(c.req.param('scheduleId')),
          ),
          200,
        ),
      )
      .post('/workspaces/:workspaceId/automation/schedules/:scheduleId/resume', async (c) =>
        respond(
          c,
          AutomationSchedule,
          await service.resumeSchedule(
            await actor(c.req.raw),
            siteId(c.req.param('workspaceId')),
            schedId(c.req.param('scheduleId')),
          ),
          200,
        ),
      )
      .post('/workspaces/:workspaceId/automation/schedules/:scheduleId/run', async (c) =>
        respond(
          c,
          AutomationRunRecord,
          await service.runNow(
            await actor(c.req.raw),
            siteId(c.req.param('workspaceId')),
            schedId(c.req.param('scheduleId')),
          ),
          200,
        ),
      )
      .post('/workspaces/:workspaceId/automation/schedules/:scheduleId/delete', async (c) =>
        respond(
          c,
          DeletedResult,
          await service.deleteSchedule(
            await actor(c.req.raw),
            siteId(c.req.param('workspaceId')),
            schedId(c.req.param('scheduleId')),
          ),
          200,
        ),
      )
      .post(
        '/workspaces/:workspaceId/automation/bulk',
        validator('json', (raw) => input(BulkScheduleCommand, raw)),
        async (c) =>
          respond(
            c,
            BulkActionResult,
            await service.bulkWorkspaceAction(
              await actor(c.req.raw),
              siteId(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .get(
        '/workspaces/:workspaceId/automation/calendar',
        validator('query', (raw) => input(CalWsQuery, raw)),
        async (c) => {
          const q = c.req.valid('query')
          return respond(
            c,
            CalendarResponse,
            await service.getCalendar(await actor(c.req.raw), {
              workspaceId: siteId(c.req.param('workspaceId')),
              ...(q.tool ? { toolFilter: q.tool } : {}),
              ...(q.startDate ? { startDate: q.startDate } : {}),
            }),
            200,
          )
        },
      )
      // The dialog asks after every change and saves exactly what the last answer showed.
      .post(
        '/workspaces/:workspaceId/automation/preview',
        validator('json', (raw) => input(SchedulePreviewInput, raw)),
        async (c) =>
          respond(
            c,
            SchedulePreview,
            await plans.preview(
              await actor(c.req.raw),
              siteId(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .post(
        '/workspaces/:workspaceId/automation/save',
        validator('json', (raw) => input(SaveSchedule, raw)),
        async (c) =>
          respond(
            c,
            Schedule,
            await plans.save(
              await actor(c.req.raw),
              siteId(c.req.param('workspaceId')),
              c.req.valid('json'),
            ),
            200,
          ),
      )
      .get('/workspaces/:workspaceId/automation/schedules/:scheduleId/rules', async (c) =>
        respond(
          c,
          RulesResponse,
          {
            items: await service.listRules(
              await actor(c.req.raw),
              siteId(c.req.param('workspaceId')),
              schedId(c.req.param('scheduleId')),
            ),
          },
          200,
        ),
      )
      .post(
        '/workspaces/:workspaceId/automation/schedules/:scheduleId/rules',
        validator('json', (raw) => input(SaveRulesInput, raw)),
        async (c) =>
          respond(
            c,
            RulesResponse,
            {
              items: await service.saveRules(
                await actor(c.req.raw),
                siteId(c.req.param('workspaceId')),
                schedId(c.req.param('scheduleId')),
                c.req.valid('json').rules,
              ),
            },
            200,
          ),
      )
      .get(
        '/workspaces/:workspaceId/automation/notifications',
        validator('query', (raw) => input(NotifWsQuery, raw)),
        async (c) => {
          const q = c.req.valid('query')
          return respond(
            c,
            NotificationListResponse,
            await service.listNotifications(
              await actor(c.req.raw),
              siteId(c.req.param('workspaceId')),
              q.includeRead !== 'false',
            ),
            200,
          )
        },
      )
      .post(
        '/workspaces/:workspaceId/automation/notifications/read',
        validator('json', (raw) => input(MarkReadInput, raw)),
        async (c) =>
          respond(
            c,
            MarkedReadResult,
            await service.markNotificationsRead(
              await actor(c.req.raw),
              siteId(c.req.param('workspaceId')),
              c.req.valid('json').ids ?? [],
            ),
            200,
          ),
      )
      .get('/workspaces/:workspaceId/automation/members', async (c) =>
        respond(
          c,
          MembersResponse,
          {
            items: await service.listMembers(await actor(c.req.raw), siteId(c.req.param('workspaceId'))),
          },
          200,
        ),
      )
      .get('/workspaces/:workspaceId/automation/job/:jobId', async (c) =>
        respond(
          c,
          JobBackrefResponse,
          {
            backref: await service.jobBackref(
              await actor(c.req.raw),
              siteId(c.req.param('workspaceId')),
              input(z.uuid(), c.req.param('jobId')),
            ),
          },
          200,
        ),
      )
      .post(
        '/workspaces/:workspaceId/automation/job-links',
        validator('json', (raw) => input(JobLinksInput, raw)),
        async (c) =>
          respond(
            c,
            JobLinksResponse,
            {
              items: await service.jobLinks(
                await actor(c.req.raw),
                siteId(c.req.param('workspaceId')),
                c.req.valid('json').jobIds,
              ),
            },
            200,
          ),
      )
  )
}

export type AutomationApi = ApplyGlobalResponse<
  ReturnType<typeof automationRoutes>,
  { [K in FailureStatus]: { json: Problem } }
>
