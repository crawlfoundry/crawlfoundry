import type {
  AccountList,
  GoogleChoices,
  GoogleMatch,
  GoogleProvider,
} from '@crawlfoundry/contracts/google'
import type { Connection, Provider, SourceFailure } from '@crawlfoundry/contracts/sources'
import { preselected, usableMatches } from './google-match.ts'

// One service of the website while Google is being connected.
export type GoogleService = { provider: GoogleProvider; list: AccountList; source: Connection | null }
export type GoogleRow =
  | { state: 'searching' }
  | { state: 'linked'; name: string }
  // Another service already counts the visitors of this website.
  | { state: 'taken'; by: Provider }
  | {
      state: 'choose'
      matches: GoogleMatch[]
      best: GoogleMatch | undefined
      accounts: AccountList['accounts']
      // An account that could not be read beside the matches of the others.
      unread: { account: string; issue: SourceFailure } | undefined
      // The connected source that lost its access with a restored backup.
      replace: string | undefined
    }
  | { state: 'missing' }
  | { state: 'none' }
  // No account: only the person who connected it can sign in again.
  | { state: 'expired'; account: string | undefined }
  | { state: 'failed'; issue: SourceFailure }

// The account that a sign-in just brought or renewed. One sign-in for both services gives
// them the same name.
export function returnedAccount(services: GoogleService[], provider: GoogleProvider, id?: string) {
  const signed = services.flatMap(({ list }) => list.accounts).find((account) => account.id === id)
  return services
    .find((service) => service.provider === provider)
    ?.list.accounts.find(
      (account) => account.id === signed?.id || (account.own && account.label === signed?.label),
    )?.id
}

export function googleRow(
  { provider, list, source }: GoogleService,
  choice: GoogleChoices[GoogleProvider] | undefined,
  returned?: string,
): GoogleRow {
  if (source && source.provider !== provider) return { state: 'taken', by: source.provider }
  const own = (id: string) => list.accounts.some((account) => account.id === id && account.own)
  if (source && !source.restored) {
    const { current, failures } = choice?.ok ? choice.found : { current: null, failures: [] }
    const expired = failures.some((row) => row.account === current && row.issue === 'access')
    return expired
      ? { state: 'expired', account: current && own(current) ? current : undefined }
      : { state: 'linked', name: source.label.replace('sc-domain:', '') }
  }
  if (!choice) return { state: 'searching' }
  if (!choice.ok)
    return choice.issue === 'access'
      ? { state: 'expired', account: list.accounts.find((account) => account.own)?.id }
      : { state: 'failed', issue: choice.issue }
  const { found, suggestion } = choice
  if (!found.accounts.length) return { state: 'missing' }
  const matches = usableMatches(found, source?.target)
  if (matches.length) {
    const same = matches.filter((match) => match.target === suggestion?.target)
    return {
      state: 'choose',
      matches,
      best: source
        ? preselected(found, source.target, returned)
        : (same.find((match) => match.account === returned) ??
          same.find((match) => match.account === suggestion?.account)),
      accounts: found.accounts,
      unread: found.failures[0],
      replace: source?.id,
    }
  }
  const lost = found.failures.find((row) => row.issue === 'access' && own(row.account))
  if (lost) return { state: 'expired', account: lost.account }
  const failed = found.failures.find((row) => row.issue !== 'access')
  if (failed) return { state: 'failed', issue: failed.issue }
  return found.failures.length === found.accounts.length
    ? { state: 'expired', account: undefined }
    : { state: 'none' }
}
