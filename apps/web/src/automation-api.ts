import { hc } from 'hono/client'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { z } from 'zod'
import type { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import {
  AutomationMember,
  AutomationPolicy,
  type AutomationPolicyCommand,
  AutomationRunRecord,
  AutomationSchedule,
  AutomationToolKind,
  BulkActionResult,
  type BulkScheduleCommand,
  CalendarResponse,
  type CreateScheduleInput,
  JobScheduleBackref,
  NotificationListResponse,
  NotificationRule,
  type NotificationRuleInput,
  ScheduleId,
  ScheduleListResponse,
  type UpdateScheduleInput,
} from '@crawlfoundry/contracts/automation'
import {
  SaveSchedule,
  Schedule,
  SchedulePreview,
  SchedulePreviewInput,
} from '@crawlfoundry/contracts/schedules'
import type { Dashboard } from '@crawlfoundry/contracts/audit'
import { canInvite } from '@crawlfoundry/contracts/organization'
import type { AutomationApi } from '@crawlfoundry/server/automation'
import { read, write } from './api-response.ts'
import { usePage, useSessionPage } from './context.ts'

const client = hc<AutomationApi>('/').api.v1

const DeletedResult = z.strictObject({ deleted: z.literal(true) })
const MarkedReadResult = z.strictObject({ marked: z.int().nonnegative() })
const RulesResponse = z.strictObject({ items: z.array(NotificationRule) })
const MembersResponse = z.strictObject({ items: z.array(AutomationMember) })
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

// The server accepts POST only as JSON, also for actions without a body.
function action(session: string, access: string) {
  return { ...hdr(session, access), 'Content-Type': 'application/json' }
}

function hdr(session: string, access?: string) {
  return {
    'X-Crawl-Session': session,
    ...(access ? { 'X-Crawl-Access': access } : {}),
  }
}

// Writes carry the access revision the page last saw for that website. The server refuses
// the write when access changed in the meantime. Organization-wide bulk actions check each
// website on the server and send none.
export function siteAccess(
  sites: ReadonlyArray<{ workspaceId: WorkspaceId; accessRevision: string }>,
  workspaceId: WorkspaceId,
): string {
  return sites.find((s) => s.workspaceId === workspaceId)?.accessRevision ?? ''
}

// Buying, deleting and approving belong to the manage level of the website.
export function managesSite(
  data: Pick<Dashboard, 'directory'>,
  site: { organizationId: string; canStart: boolean },
) {
  const organization = data.directory?.organizations.find(
    (entry) => entry.organizationId === site.organizationId,
  )
  return site.canStart && (!organization || canInvite(organization))
}
// Edit may plan what costs nothing. The server checks the same in jobs.guard_automation_schedule.
export const plansTool = (tool: AutomationToolKind, canStart: boolean, manages: boolean) =>
  ['audit', 'reports', 'index', 'watch'].includes(tool) ? canStart : manages
// "Run now" buys data or sends a report to its recipients. Only an audit and what
// looks at stored values are free of both.
export const runsTool = (tool: AutomationToolKind, canStart: boolean, manages: boolean) =>
  ['audit', 'index', 'watch'].includes(tool) ? canStart : manages
// Edit may stop a paid schedule, but not change, start or delete it. AI visibility stays with manage.
export const pausesTool = (tool: AutomationToolKind, canStart: boolean, manages: boolean) =>
  tool === 'visibility' ? manages : canStart

export const automationApi = {
  policy: (session: string, signal?: AbortSignal) =>
    read(
      client.automation.policy.$get(undefined, {
        ...(signal ? { init: { signal } } : {}),
        headers: hdr(session),
      }),
      AutomationPolicy,
    ),
  savePolicy: (session: string, json: AutomationPolicyCommand) =>
    write(client.automation.policy.$post({ json }, { headers: hdr(session) }), AutomationPolicy),
  listWorkspace: (session: string, workspaceId: WorkspaceId, signal?: AbortSignal) =>
    read(
      client.workspaces[':workspaceId'].automation.schedules.$get(
        { param: { workspaceId } },
        { ...(signal ? { init: { signal } } : {}), headers: hdr(session) },
      ),
      ScheduleListResponse,
    ),
  listOrganization: (session: string, organizationId?: OrganizationId, signal?: AbortSignal) =>
    read(
      client.automation.schedules.$get(
        { query: organizationId ? { organizationId } : {} },
        { ...(signal ? { init: { signal } } : {}), headers: hdr(session) },
      ),
      ScheduleListResponse,
    ),
  getSchedule: (
    session: string,
    workspaceId: WorkspaceId,
    scheduleId: ScheduleId,
    signal?: AbortSignal,
  ) =>
    read(
      client.workspaces[':workspaceId'].automation.schedules[':scheduleId'].$get(
        { param: { workspaceId, scheduleId } },
        { ...(signal ? { init: { signal } } : {}), headers: hdr(session) },
      ),
      AutomationSchedule,
    ),
  create: (session: string, access: string, workspaceId: WorkspaceId, json: CreateScheduleInput) =>
    write(
      client.workspaces[':workspaceId'].automation.schedules.$post(
        { param: { workspaceId }, json },
        { headers: hdr(session, access) },
      ),
      AutomationSchedule,
    ),
  update: (
    session: string,
    access: string,
    workspaceId: WorkspaceId,
    scheduleId: ScheduleId,
    json: UpdateScheduleInput,
  ) =>
    write(
      client.workspaces[':workspaceId'].automation.schedules[':scheduleId'].$post(
        { param: { workspaceId, scheduleId }, json },
        { headers: hdr(session, access) },
      ),
      AutomationSchedule,
    ),
  pause: (session: string, access: string, workspaceId: WorkspaceId, scheduleId: ScheduleId) =>
    write(
      client.workspaces[':workspaceId'].automation.schedules[':scheduleId'].pause.$post(
        { param: { workspaceId, scheduleId } },
        { headers: action(session, access) },
      ),
      AutomationSchedule,
    ),
  resume: (session: string, access: string, workspaceId: WorkspaceId, scheduleId: ScheduleId) =>
    write(
      client.workspaces[':workspaceId'].automation.schedules[':scheduleId'].resume.$post(
        { param: { workspaceId, scheduleId } },
        { headers: action(session, access) },
      ),
      AutomationSchedule,
    ),
  runNow: (session: string, access: string, workspaceId: WorkspaceId, scheduleId: ScheduleId) =>
    read(
      client.workspaces[':workspaceId'].automation.schedules[':scheduleId'].run.$post(
        { param: { workspaceId, scheduleId } },
        { headers: action(session, access) },
      ),
      AutomationRunRecord,
    ),
  remove: (session: string, access: string, workspaceId: WorkspaceId, scheduleId: ScheduleId) =>
    write(
      client.workspaces[':workspaceId'].automation.schedules[':scheduleId'].delete.$post(
        { param: { workspaceId, scheduleId } },
        { headers: action(session, access) },
      ),
      DeletedResult,
    ),
  bulkWorkspace: (
    session: string,
    access: string,
    workspaceId: WorkspaceId,
    json: BulkScheduleCommand,
  ) =>
    write(
      client.workspaces[':workspaceId'].automation.bulk.$post(
        { param: { workspaceId }, json },
        { headers: hdr(session, access) },
      ),
      BulkActionResult,
    ),
  bulkOrg: (
    session: string,
    access: string,
    organizationId: OrganizationId | undefined,
    json: BulkScheduleCommand,
  ) =>
    write(
      client.automation.bulk.$post(
        { query: organizationId ? { organizationId } : {}, json },
        { headers: hdr(session, access) },
      ),
      BulkActionResult,
    ),
  calendar: (
    session: string,
    query: {
      organizationId?: OrganizationId
      workspaceId?: WorkspaceId
      site?: WorkspaceId | 'mine'
      tool?: AutomationToolKind
      startDate?: string
    },
    signal?: AbortSignal,
  ) =>
    read(
      client.automation.calendar.$get(
        { query },
        { ...(signal ? { init: { signal } } : {}), headers: hdr(session) },
      ),
      CalendarResponse,
    ),
  // Filled in here, because the transport takes complete values.
  preview: async (
    session: string,
    access: string,
    workspaceId: WorkspaceId,
    input: SchedulePreviewInput,
  ) =>
    read(
      client.workspaces[':workspaceId'].automation.preview.$post(
        { param: { workspaceId }, json: SchedulePreviewInput.parse(input) },
        { headers: hdr(session, access) },
      ),
      SchedulePreview,
    ),
  save: async (session: string, access: string, workspaceId: WorkspaceId, input: SaveSchedule) =>
    write(
      client.workspaces[':workspaceId'].automation.save.$post(
        { param: { workspaceId }, json: SaveSchedule.parse(input) },
        { headers: hdr(session, access) },
      ),
      Schedule,
    ),
  saveRules: (
    session: string,
    access: string,
    workspaceId: WorkspaceId,
    scheduleId: ScheduleId,
    rules: NotificationRuleInput[],
  ) =>
    write(
      client.workspaces[':workspaceId'].automation.schedules[':scheduleId'].rules.$post(
        { param: { workspaceId, scheduleId }, json: { rules } },
        { headers: hdr(session, access) },
      ),
      RulesResponse,
    ),
  notificationsWorkspace: (
    session: string,
    workspaceId: WorkspaceId,
    includeRead = true,
    signal?: AbortSignal,
  ) =>
    read(
      client.workspaces[':workspaceId'].automation.notifications.$get(
        { param: { workspaceId }, query: { includeRead: includeRead ? 'true' : 'false' } },
        { ...(signal ? { init: { signal } } : {}), headers: hdr(session) },
      ),
      NotificationListResponse,
    ),
  notificationsOrg: (
    session: string,
    organizationId?: OrganizationId,
    includeRead = true,
    signal?: AbortSignal,
  ) =>
    read(
      client.automation.notifications.$get(
        {
          query: {
            ...(organizationId ? { organizationId } : {}),
            includeRead: includeRead ? 'true' : 'false',
          },
        },
        { ...(signal ? { init: { signal } } : {}), headers: hdr(session) },
      ),
      NotificationListResponse,
    ),
  markRead: (session: string, access: string, workspaceId: WorkspaceId, ids?: string[]) =>
    write(
      client.workspaces[':workspaceId'].automation.notifications.read.$post(
        { param: { workspaceId }, json: ids ? { ids } : {} },
        { headers: hdr(session, access) },
      ),
      MarkedReadResult,
    ),
  members: (session: string, workspaceId: WorkspaceId, signal?: AbortSignal) =>
    read(
      client.workspaces[':workspaceId'].automation.members.$get(
        { param: { workspaceId } },
        { ...(signal ? { init: { signal } } : {}), headers: hdr(session) },
      ),
      MembersResponse,
    ),
  jobBackref: (session: string, workspaceId: WorkspaceId, jobId: string, signal?: AbortSignal) =>
    read(
      client.workspaces[':workspaceId'].automation.job[':jobId'].$get(
        { param: { workspaceId, jobId } },
        { ...(signal ? { init: { signal } } : {}), headers: hdr(session) },
      ),
      JobBackrefResponse,
    ),
  jobLinks: (session: string, workspaceId: WorkspaceId, jobIds: string[], signal?: AbortSignal) =>
    read(
      client.workspaces[':workspaceId'].automation['job-links'].$post(
        { param: { workspaceId }, json: { jobIds } },
        { ...(signal ? { init: { signal } } : {}), headers: hdr(session) },
      ),
      JobLinksResponse,
    ),
}

export function useWorkspaceSchedules(workspaceId: WorkspaceId, enabled = true) {
  const { data, generation } = usePage()
  return useQuery({
    queryKey: ['automation-schedules', workspaceId, generation],
    enabled: enabled && !!data.identity.session,
    queryFn: ({ signal }) => automationApi.listWorkspace(data.identity.session, workspaceId, signal),
    staleTime: 10_000,
  })
}

export function useOrganizationSchedules(organizationId?: OrganizationId, enabled = true) {
  const { data, generation } = usePage()
  return useQuery({
    queryKey: ['automation-org-schedules', organizationId ?? 'all', generation],
    enabled: enabled && !!data.identity.session,
    queryFn: ({ signal }) =>
      automationApi.listOrganization(data.identity.session, organizationId, signal),
    staleTime: 10_000,
  })
}

export function useAutomationCalendar(
  query: {
    organizationId?: OrganizationId
    workspaceId?: WorkspaceId
    site?: WorkspaceId | 'mine'
    tool?: AutomationToolKind
    startDate?: string
  },
  enabled = true,
) {
  const { data, generation } = usePage()
  return useQuery({
    queryKey: ['automation-calendar', query, generation],
    enabled: enabled && !!data.identity.session,
    queryFn: ({ signal }) => automationApi.calendar(data.identity.session, query, signal),
    staleTime: 10_000,
  })
}

export function useWorkspaceNotifications(workspaceId: WorkspaceId, enabled = true) {
  const { data, generation } = usePage()
  return useQuery({
    queryKey: ['automation-notifications', workspaceId, generation],
    enabled: enabled && !!data.identity.session,
    queryFn: ({ signal }) =>
      automationApi.notificationsWorkspace(data.identity.session, workspaceId, true, signal),
    staleTime: 10_000,
  })
}

// The bell of the top bar reads every organization the member belongs to.
export function useOrganizationNotifications(organizationId?: OrganizationId) {
  const { data, generation } = useSessionPage()
  return useQuery({
    queryKey: ['automation-org-notifications', organizationId ?? 'all', generation],
    enabled: !!data.identity.session,
    queryFn: ({ signal }) =>
      automationApi.notificationsOrg(data.identity.session, organizationId, true, signal),
    staleTime: 10_000,
    refetchInterval: 60_000,
  })
}

export function useAutomationPolicy(enabled = true) {
  const { data, generation } = usePage()
  return useQuery({
    queryKey: ['automation-policy', generation],
    enabled: enabled && !!data.identity.session,
    queryFn: ({ signal }) => automationApi.policy(data.identity.session, signal),
    staleTime: 30_000,
  })
}

export function useAutomationMembers(workspaceId: WorkspaceId, enabled = true) {
  const { data, generation } = usePage()
  return useQuery({
    queryKey: ['automation-members', workspaceId, generation],
    enabled: enabled && !!data.identity.session,
    queryFn: ({ signal }) => automationApi.members(data.identity.session, workspaceId, signal),
    staleTime: 30_000,
  })
}

export function useJobBackref(workspaceId: WorkspaceId, jobId: string, enabled = true) {
  const { data, generation } = usePage()
  return useQuery({
    queryKey: ['automation-job-backref', workspaceId, jobId, generation],
    enabled: enabled && !!data.identity.session && !!jobId,
    queryFn: ({ signal }) => automationApi.jobBackref(data.identity.session, workspaceId, jobId, signal),
    staleTime: 15_000,
  })
}

export function useInvalidateAutomation() {
  const qc = useQueryClient()
  return () => qc.invalidateQueries({ queryKey: ['automation-'] })
}
