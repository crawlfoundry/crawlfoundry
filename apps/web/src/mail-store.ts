import { useQuery, useQueryClient } from '@tanstack/react-query'
import { hc } from 'hono/client'
import type { MailApi } from '@crawlfoundry/server/mail'
import { MailSettings, type MailFailure } from '@crawlfoundry/contracts/mail'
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

export function useMailSettings() {
  const session = useSessionPage().data.identity.session
  const headers = { 'X-Crawl-Session': session }
  const queryKey = ['operator-mail', session]
  const queries = useQueryClient()
  const settings = useQuery({
    queryKey,
    queryFn: ({ signal }) => read(mailApi.$get({}, { init: { signal }, headers }), MailSettings),
    refetchInterval: (query) => (query.state.data?.test?.state === 'pending' ? 3000 : false),
    retry: false,
  })
  return { settings, headers, stored: (next: MailSettings) => queries.setQueryData(queryKey, next) }
}
