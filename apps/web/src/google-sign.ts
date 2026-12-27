import { useState } from 'react'
import type { GoogleMatch, GoogleProvider, GoogleRequest } from '@crawlfoundry/contracts/google'
import type { SourceFailure } from '@crawlfoundry/contracts/sources'
import { leaveForProvider, useConnectVisit } from './connect-visit.ts'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { accountName, freeName, type GoogleAccount } from './google-match.ts'

export const googleFailures = {
  access: 'gcExpired',
  unavailable: 'gcDown',
  quota: 'gcQuota',
  setup: 'gcApi',
  invalid: 'gcOdd',
  mismatch: 'gcOdd',
  empty: 'gcOdd',
} as const satisfies Record<SourceFailure, string>

// Signing in leaves the app. Google returns to the view and the window it started from.
export function useSignIn() {
  const { client, data, t } = usePage()
  const { run, pending, error } = useCommand()
  const [last, remember] = useState<() => void>()
  const away = useConnectVisit()?.away === true
  // `change`: the sign-in gives a connected service another account.
  function begin(input: GoogleRequest, provider: GoogleProvider, change = false) {
    const start = () =>
      run(
        () => client.googleBegin(input),
        ({ url }) => {
          leaveForProvider({ provider, change })
          window.location.assign(url)
        },
      )
    remember(() => start)
    start()
  }
  return {
    pending: pending || away,
    error,
    again: () => last?.(),
    // One sign-in covers every service it names.
    add: (
      [first, second]: [GoogleProvider, GoogleProvider?],
      accounts: GoogleAccount[],
      change?: boolean,
    ) => {
      const account = {
        label: freeName(t('gcOwnName', { name: data.identity.name }), accounts),
        shared: false,
      }
      const input = second
        ? { ...account, providers: [first, second] as [GoogleProvider, GoogleProvider] }
        : { ...account, provider: first }
      begin(input, first, change)
    },
    renew: (provider: GoogleProvider, account: string) => begin({ provider, renew: account }, provider),
  }
}
export function useMatchText(accounts: GoogleAccount[]) {
  const { t, locale } = usePage()
  return (match: GoogleMatch) => {
    const account = accounts.find((row) => row.id === match.account)
    const path = URL.parse(match.target)?.pathname ?? ''
    const reach = {
      domain: 'gcReachDomain',
      https: 'gcReachHttps',
      http: 'gcReachHttp',
      part: 'gcReachPart',
    } as const
    return {
      name:
        match.reach === 'domain'
          ? match.target.slice('sc-domain:'.length)
          : match.reach
            ? match.target
            : match.name,
      covers: match.reach
        ? t(reach[match.reach], { path })
        : t('gcReachAnalytics', { id: match.target }),
      account: account ? accountName(account, accounts, locale) : '',
    }
  }
}
