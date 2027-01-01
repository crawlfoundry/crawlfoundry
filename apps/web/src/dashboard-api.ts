import { hc } from 'hono/client'
import { RunCancellation } from '@crawlfoundry/contracts/runs'
import type { AuditApi } from '@crawlfoundry/server/audit'
import { read } from './api-response.ts'

const routes = hc<AuditApi>('/').api.v1
export function stopRun(
  session: string,
  access: string,
  runId: string,
  place: { workspaceId: string } | { organizationId: string },
) {
  const options = { headers: { 'X-Crawl-Session': session, 'X-Crawl-Access': access } }
  const json = { confirmed: true } as const
  return read(
    'workspaceId' in place
      ? routes.workspaces[':workspaceId'].runs[':runId'].cancel.$post(
          { param: { ...place, runId }, json },
          options,
        )
      : routes.organizations[':organizationId'].runs[':runId'].cancel.$post(
          { param: { ...place, runId }, json },
          options,
        ),
    RunCancellation,
  )
}
