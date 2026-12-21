import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { AccountState, PurchasePreference } from '@crawlfoundry/contracts/account'
import { api } from './api.ts'
import { useSessionPage } from './context.ts'

// "Small purchases without asking": a setting of the person (account settings).
// It only decides whether the app asks again: the server still requires the
// confirmation with the quoted maximum.
const fallback: PurchasePreference = { quiet: true, limitCents: 10 }
export const accountKey = (session: string, generation: number) => ['account', session, generation]
export type QuietPurchase = { cents: number; allowed: () => boolean }

export function usePurchasePreference() {
  const { data, generation, feed } = useSessionPage()
  const { session } = data.identity
  const queries = useQueryClient()
  const key = accountKey(session, generation)
  const account = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => api.account(session, signal),
    staleTime: 60000,
    retry: false,
  })
  const value = account.data?.purchases ?? fallback
  function currentPreference() {
    const state = queries.getQueryState<AccountState>(key)
    if (state?.status !== 'success' || state.fetchStatus !== 'idle' || state.isInvalidated)
      return undefined
    return state.data?.purchases
  }
  async function change(quiet: boolean) {
    const expected = account.data?.purchases
    if (!expected || expected !== currentPreference()) return false
    const result = await api.changeAccount(session, {
      action: 'purchases',
      purchases: { ...expected, quiet },
      expected,
    })
    if (feed.getSnapshot().generation !== generation) return false
    if (!result.ok) {
      await queries.invalidateQueries({ queryKey: key, exact: true })
      return false
    }
    await queries.cancelQueries({ queryKey: key, exact: true })
    if (feed.getSnapshot().generation !== generation) return false
    queries.setQueryData<AccountState>(key, result.account)
    return true
  }
  // Capture the total at the click. Recheck that same total before every part.
  // Only the server can also see a change made from another session.
  function quietPurchase(cents: number): QuietPurchase | undefined {
    const allowed = () => {
      const current = currentPreference()
      return !!current?.quiet && cents < current.limitCents
    }
    return allowed() ? { cents, allowed } : undefined
  }
  return { ...value, change, quietPurchase }
}
