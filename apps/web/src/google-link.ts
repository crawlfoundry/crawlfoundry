import { useRef, useState } from 'react'
import type { GoogleMatch, GoogleProvider } from '@crawlfoundry/contracts/google'
import type { SourceFailure } from '@crawlfoundry/contracts/sources'
import { errorLabel, RequestError } from './api.ts'
import type { ConnectVisit } from './connect-visit.ts'
import { usePage } from './context.ts'
import { matchKey } from './google-match.ts'
import type { GoogleRow } from './google-rows.ts'
import {
  googleFeatures,
  useGoogleServices,
  type GoogleJoined,
  type GoogleShown,
} from './google-services.ts'
import { googleFailures } from './google-sign.ts'
import { readDaily } from './site-parts.tsx'

// The value of a service that stays as it is, and of one that waits for a choice.
export const skipped = 'skip'
export const undecided = 'open'
type Choosable = Extract<GoogleRow, { state: 'choose' }>
type Job = { provider: GoogleProvider; match: GoogleMatch; replace: string | undefined }
const isLost = (error: unknown) =>
  error instanceof RequestError && ['unauthorized', 'forbidden', 'not_found'].includes(error.code)

// What gets connected in the window for Google, and what the server answered to it.
export function useGoogleLink(visit: ConnectVisit) {
  const { t, client, feed } = usePage()
  const [joined, join] = useState<GoogleJoined>({})
  const services = useGoogleServices(visit, joined)
  const [picked, pick] = useState<Partial<Record<GoogleProvider, string>>>({})
  const [troubles, report] = useState<Partial<Record<GoogleProvider, string>>>({})
  // The same choice keeps its request, so repeating a lost answer connects nothing twice.
  const requests = useRef(new Map<string, string>())
  const said = (issue: SourceFailure) => t(googleFailures[issue])

  const choosable = services.rows.flatMap(({ provider, row }) =>
    row.state === 'choose' ? [{ provider, row }] : [],
  )
  const choice = (provider: GoogleProvider, { matches, best }: Choosable) => {
    const value = picked[provider] ?? (best ? matchKey(best) : undecided)
    return { value, match: matches.find((match) => matchKey(match) === value) }
  }
  const jobs = choosable.flatMap(({ provider, row }): Job[] => {
    const { match } = choice(provider, row)
    return match ? [{ provider, match, replace: row.replace }] : []
  })

  async function send({ provider, match, replace }: Job) {
    const id = provider + ' ' + matchKey(match)
    const request = requests.current.get(id) ?? crypto.randomUUID()
    requests.current.set(id, request)
    const { account, target } = match
    try {
      const result = await client.sourceConnect({
        request,
        input: { login: { provider, account }, target, ...(replace ? { replace } : {}) },
      })
      requests.current.delete(id)
      if (!result.ok) return { provider, trouble: said(result.issue) }
      await readDaily(client, googleFeatures[provider], result.state.source)
      return { provider, source: result.state.source }
    } catch (error) {
      if (isLost(error)) throw error
      return { provider, trouble: t(errorLabel(error)) }
    }
  }
  async function connect(list: Job[]) {
    report({})
    const answers = await Promise.all(list.map(send))
    const next: GoogleJoined = {}
    const failed: typeof troubles = {}
    for (const { provider, source, trouble } of answers) {
      if (trouble) failed[provider] = trouble
      else if (source) next[provider] = source
    }
    // Whose account it is now, so the end of the window can offer to share it.
    if (Object.keys(next).length) await services.choices.refetch().catch(() => undefined)
    join((before) => ({ ...before, ...next }))
    report(failed)
    feed.refresh()
    // Somebody else may have connected the service in between.
    if (Object.keys(failed).length) services.start.refetch().catch(() => undefined)
    return Object.keys(failed).length === 0
  }
  return {
    ...services,
    joined,
    join,
    troubles,
    choosable,
    choice,
    pick(provider: GoogleProvider, value: string) {
      report((before) => ({ ...before, [provider]: undefined }))
      pick((before) => ({ ...before, [provider]: value }))
    },
    ready:
      jobs.length > 0 &&
      !choosable.some(({ provider, row }) => choice(provider, row).value === undecided),
    connect: () => connect(jobs),
    // The same property read with another account.
    replace: (provider: GoogleProvider, match: GoogleMatch, source: string) =>
      connect([{ provider, match, replace: source }]),
  }
}
export type GoogleLink = ReturnType<typeof useGoogleLink>
// A connected service, as opposed to one that waits, is missing or belongs to somebody else.
export const linkedHere = ({ provider, source }: GoogleShown) =>
  source?.provider === provider && !source.restored ? source : undefined
