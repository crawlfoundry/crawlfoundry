import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChatSettings, type ChatOptions } from '@crawlfoundry/contracts/chat'
import { canAdminister, type Organization } from '@crawlfoundry/contracts/organization'
import type { z } from 'zod'
import { usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { orgApi } from './organization-api.ts'

// Whether an organization lets its people ask, for its owner and admins. The settings and the
// place where a question was typed read and change the same.
export type Options = z.infer<typeof ChatOptions>
export type ChatChange = Partial<Omit<ChatSettings, 'revision'>>

const useKey = (org: Organization | undefined) => [
  'chat-options',
  usePage().generation,
  org?.organizationId,
  org?.accessRevision,
]

export function useChatOptions(org: Organization | undefined, wanted = true) {
  const { data } = usePage()
  return useQuery({
    queryKey: useKey(org),
    queryFn: ({ signal }) => orgApi(data.identity.session, org!).chat(signal),
    enabled: wanted && !!org && canAdminister(org),
    retry: false,
  })
}

export function useChatChange(org: Organization, known: Options) {
  const { data, feed } = usePage()
  const queryKey = useKey(org)
  const cache = useQueryClient()
  // The page around this hears of a saved answer a moment later. Until then its settings are the
  // former ones, and the next change would send those back.
  const options = cache.getQueryData<Options>(queryKey) ?? known
  const command = useCommand()
  const [wish, want] = useState<ChatChange>({})
  // A model that cannot answer gives way to one that can.
  const offered = (name: string) => (options.usable.includes(name) ? name : (options.usable[0] ?? name))
  const change = (next: ChatChange) => {
    if (command.pending) return
    want(next)
    command.run(
      async () => {
        const saved = await feed.own(() => {
          const { fast, deep } = options
          const chosen = next.enabled ? { fast: offered(fast), deep: offered(deep) } : {}
          const { shape } = ChatSettings
          const json = ChatSettings.parse(
            Object.fromEntries(
              Object.keys(shape).map((name) => [
                name,
                { ...options, ...chosen, ...next }[name as keyof ChatSettings],
              ]),
            ),
          )
          return orgApi(data.identity.session, org).saveChat(json)
        })
        // A read from before the change must not bring its settings back.
        await cache.cancelQueries({ queryKey })
        return saved
      },
      (saved) => {
        // Whether a page offers questions follows from it.
        cache.invalidateQueries({ queryKey: ['chat-tiers'] }).catch(feed.fail)
        cache.setQueryData(queryKey, saved)
      },
    )
  }
  return { change, command, options: command.pending ? { ...options, ...wish } : options }
}

// Why this person cannot ask here now, and whether they can change it themselves.
// switch: one click allows questions. model: they are allowed, but only another model answers.
// setup: the operator connects a model first. The others can only read who helps.
export type ChatOff =
  'pending' | 'failed' | 'switch' | 'model' | 'setup' | 'operator' | 'admins' | 'right' | 'closed'
export const solvable = (off: ChatOff) => off === 'switch' || off === 'model' || off === 'setup'

export function useChatOff(wanted: boolean) {
  const { data, site } = usePage()
  const { directory } = data
  const org = directory?.organizations.find((o) => o.organizationId === site.organizationId)
  const query = useChatOptions(org, wanted)
  const options = query.data
  const cloud = directory?.linked === 'cloud'
  const reason = (): ChatOff => {
    if (!org || !canAdminister(org)) return cloud ? 'closed' : site.canStart ? 'admins' : 'right'
    if (!site.canStart) return 'right'
    if (!options) return query.isError ? 'failed' : 'pending'
    if (options.enabled && (options.ready.fast || options.ready.deep)) return 'right'
    // An own account of the installation only answers the person who runs it. A local model and
    // the own AI of this person answer as well.
    const answers =
      cloud || directory?.operator || ['local', 'personal'].some((name) => options.usable.includes(name))
    if (options.usable.length && answers) return options.enabled ? 'model' : 'switch'
    // Where the service sells the answers itself, nobody here can add a model.
    if (cloud) return 'closed'
    return directory?.operator ? 'setup' : 'operator'
  }
  return { org, query, reason: reason() }
}
