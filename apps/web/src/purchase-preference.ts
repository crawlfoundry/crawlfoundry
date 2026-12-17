import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { AccountState, PurchasePreference } from '@crawlfoundry/contracts/account'
import { api } from './api.ts'
import { useSessionPage } from './context.ts'

// "Small purchases without asking": a setting of the person (account settings).
// It only decides whether the app asks again: the server still requires the
// confirmation with the quoted maximum.
const fallback: PurchasePreference = { quiet: true, limitCents: 10 }
export const accountKey = (session: string, generation: number) => ['account', session, generation]

export function usePurchasePreference() {
  const { data, generation } = useSessionPage()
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
  async function change(quiet: boolean) {
    const result = await api.changeAccount(session, {
      action: 'purchases',
      purchases: { ...value, quiet },
    })
    if (result.ok) queries.setQueryData<AccountState>(key, result.account)
    return result.ok
  }
  return { ...value, change }
}
