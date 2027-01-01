import { useEffect, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { z } from 'zod'
import type { Site } from '@crawlfoundry/contracts/access'
import {
  AiChanged,
  PersonalAi,
  type AiWay,
  type GeminiLink,
  type GoogleInvoice,
  type PersonalWay,
} from '@crawlfoundry/contracts/ai-payer'
import { ChatgptDisconnect, ChatgptModels, ChatgptStart } from '@crawlfoundry/contracts/chat'
import {
  ComputerRemoved,
  StarterPairing,
  StarterView,
  type StarterControl,
} from '@crawlfoundry/contracts/computer'
import { actionClient } from './action-client.ts'
import { payerLabel } from './ai-connect-state.ts'
import { useAi } from './ai-display.ts'
import { read } from './api-response.ts'
import { useSessionPage, type Page } from './context.ts'
import type { Locale } from './messages.ts'
import { centDigits, euro, inEuro, usdCeiling } from './supplier-money.ts'

// The own AI of a person. It belongs to the person, and the website says whether it may be used.
export function aiPayerApi(session: string, site: Site) {
  const { send } = actionClient(session, site, undefined, () => Promise.resolve())
  const post = (path: string, body: unknown = {}) => send('/account/' + path, { method: 'POST', body })
  const control = (body: z.infer<typeof StarterControl>) => read(post('starter', body), ComputerRemoved)
  return {
    view: (signal: AbortSignal) =>
      read(send('/workspaces/' + site.workspaceId + '/ai-payer', { signal }), PersonalAi),
    choose: (way: PersonalWay | null) => read(post('ai-payer', { way }), AiChanged),
    linkGemini: (body: z.input<typeof GeminiLink>) => read(post('gemini/connect', body), AiChanged),
    unlinkGemini: () => read(post('gemini/disconnect'), AiChanged),
    startChatgpt: () => read(post('chatgpt/connect'), ChatgptStart),
    // Looks at the account again and ends a pause.
    checkChatgpt: () => read(send('/account/chatgpt/models'), ChatgptModels),
    unlinkChatgpt: () => read(post('chatgpt/disconnect'), ChatgptDisconnect),
    starter: (signal: AbortSignal) => read(send('/account/starter', { signal }), StarterView),
    // The one-time code only returns to the caller. Never put it in a query.
    code: () => read(post('starter/code'), StarterPairing),
    removeStarter: (id: string) => control({ action: 'remove', id }),
    cancelOrder: ({ id, generation }: { id: string; generation: number }) =>
      control({ action: 'cancel', id, generation }),
  }
}

const usual = 30_000
const soon = 3_000
// Somebody without AI asks for none of it, wherever the connection is used.
export function useAiPayer(
  site: Site | undefined,
  enabled = true,
  // Sooner while the person waits for something to happen elsewhere.
  hurry?: (view: PersonalAi) => boolean,
) {
  const on = useAi() && enabled
  const { data } = useSessionPage()
  const { session } = data.identity
  const cache = useQueryClient()
  const query = useQuery({
    queryKey: ['ai-payer', session, site?.workspaceId, site?.accessRevision],
    queryFn: ({ signal }) => aiPayerApi(session, site!).view(signal),
    enabled: on && !!site,
    refetchInterval: ({ state }) => (state.data && hurry?.(state.data) ? soon : usual),
    refetchOnWindowFocus: true,
    retry: false,
  })
  // Whether the chat is offered follows from it.
  const view = on ? query.data : undefined
  const state = view && JSON.stringify([view.chat, view.text])
  const known = useRef(state)
  useEffect(() => {
    const before = known.current
    known.current = state
    if (!before || !state || before === state) return
    for (const key of ['chat-tiers', 'chat-options'])
      cache.invalidateQueries({ queryKey: [key] }).catch(() => undefined)
  }, [state, cache])
  return { ...query, view, state }
}

export function useStarter(site: Site | undefined, enabled: boolean, hurry = false) {
  const on = useAi() && enabled
  const { data } = useSessionPage()
  const { session } = data.identity
  return useQuery({
    queryKey: ['ai-starter', session],
    queryFn: ({ signal }) => aiPayerApi(session, site!).starter(signal),
    enabled: on && !!site,
    refetchInterval: hurry ? soon : usual,
    refetchOnWindowFocus: true,
    retry: false,
  })
}

// Google bills in US dollars, shown in euros at the rate of the operator. Rounded up, never down.
export const googleMost = (amount: string, locale: Locale, rate: string | null | undefined) =>
  rate && /[1-9]/.test(rate)
    ? euro(centDigits(inEuro(amount, rate), 'up'), locale)
    : usdCeiling(amount, locale)

type Priced = { way?: AiWay | undefined; google?: z.infer<typeof GoogleInvoice> | undefined }
// Who answers, and with an own key the most Google may charge for it.
export function personalPrice(
  { t, locale, site }: Pick<Page, 't' | 'locale' | 'site'>,
  { way = 'wallet', google }: Priced,
) {
  if (google) return t('myGooglePrice', { price: googleMost(google.maximum, locale, site.eurPerUsd) })
  return t(payerLabel(way))
}
