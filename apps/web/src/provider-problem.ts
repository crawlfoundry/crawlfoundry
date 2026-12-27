import { ProviderSetupReason } from '@crawlfoundry/contracts/provider-settings'
import { RequestError } from './api-response.ts'
import type { Label } from './messages.ts'
import { accessPage, pageWords, type LinkPage, type ProviderPages } from './provider-links.ts'

// The state of a stored account in two or three words.
export const problemStates = {
  invalid_key: 'prvOutcome_auth',
  balance: 'prvEmpty',
  key_limit: 'prvKeyFull',
  blocked: 'prvBlocked',
  unavailable: 'prvOutcome_unavailable',
  wrong_organization: 'prvWrongKey',
} as const satisfies Record<ProviderSetupReason, Label>

// Why the server did not take a new key.
export function refusedKey(error: unknown): ProviderSetupReason | undefined {
  const fields = error instanceof RequestError ? error.fields : []
  return ProviderSetupReason.safeParse(fields.find(({ path }) => path === 'secret')?.issue).data
}

// Where the operator settles it. A refused key is replaced with the link at its field.
export function problemPage(
  pages: ProviderPages | null,
  reason: ProviderSetupReason | undefined,
): { page: LinkPage; words: Label } | undefined {
  if (!pages || !reason) return undefined
  if (reason === 'balance' && pages.credits) return { page: 'credits', words: pageWords.credits }
  const page = accessPage(pages)
  return page && (reason === 'balance' || reason === 'key_limit' || reason === 'blocked')
    ? { page, words: 'lkAccount' }
    : undefined
}
