import { useQuery, useQueryClient } from '@tanstack/react-query'
import { hc } from 'hono/client'
import type { MailApi } from '@crawlfoundry/server/mail'
import { MailSettings, type MailFailure, type MailResult } from '@crawlfoundry/contracts/mail'
import { read } from './api.ts'
import { useSessionPage } from './context.ts'
import type { Label } from './messages.ts'

// The mail server of the installation. Its password never comes back from there.
export const mailApi = hc<MailApi>('/').api.v1.operator.mail
export const mailFailures: Record<MailFailure, Label> = {
  connection: 'mailFailConnection',
  timeout: 'mailFailTimeout',
  tls: 'mailFailTls',
  auth: 'mailFailAuth',
  rejected: 'mailFailRejected',
  unavailable: 'mailFailUnavailable',
  setup: 'mailFailSetup',
}
export const mailIssues = {
  conflict: 'mailConflict',
  password_required: 'mailPasswordRequired',
  not_configured: 'mailNotConfigured',
} as const satisfies Record<Extract<MailResult, { ok: false }>['issue'], Label>

// Sends and stores without reading. A part that shows up only once the page has read the settings
// must not read them again, or a failed answer would start over without end.
export function useMailAccess() {
  const session = useSessionPage().data.identity.session
  const queryKey = ['operator-mail', session]
  const queries = useQueryClient()
  return {
    queryKey,
    headers: { 'X-Crawl-Session': session },
    stored: (next: MailSettings) => queries.setQueryData(queryKey, next),
  }
}
export function useMailSettings() {
  const { queryKey, headers, stored } = useMailAccess()
  const settings = useQuery({
    queryKey,
    queryFn: ({ signal }) => read(mailApi.$get({}, { init: { signal }, headers }), MailSettings),
    refetchInterval: (query) => (query.state.data?.test?.state === 'pending' ? 3000 : false),
    retry: false,
  })
  return { settings, headers, stored }
}
