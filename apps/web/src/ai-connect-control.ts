import { useEffect, useRef, useState } from 'react'
import type { z } from 'zod'
import type { Site } from '@crawlfoundry/contracts/access'
import {
  GeminiLink,
  personal,
  type PersonalAi,
  type PersonalWay,
} from '@crawlfoundry/contracts/ai-payer'
import type { StarterPairing } from '@crawlfoundry/contracts/computer'
import { aiPayerApi, useAiPayer, useStarter } from './ai-payer-api.ts'
import { caseOf, offered, ways, type Link } from './ai-connect-state.ts'
import { useAi } from './ai-display.ts'
import { leaveFor, onReturn, returned, takeReturn } from './ai-return.ts'
import { errorLabel, RequestError } from './api-response.ts'
import { useSessionPage } from './context.ts'
import { useExpired } from './evidence.tsx'
import type { Label } from './messages.ts'

// Connecting, checking, choosing and disconnecting the own AI. The card in the chat, the window
// and the account all work with this, so there is one way to do each.

const refusals: Record<string, Label> = {
  denied: 'myDenyNo',
  ineligible: 'myDenyPlan',
  quota: 'myDenyUsed',
  scope: 'myDenyScope',
}
const refusal = (result: string) => refusals[result] ?? 'myDenyElse'
// How long a computer that was just connected may look at its plan before it counts as signed out.
const settling = 15_000
// Nobody runs a command on a phone.
const isPhone = () =>
  window.matchMedia('(max-width: 690px), (pointer: coarse) and (hover: none)').matches

// What can be connected, what answers now, and which one is on screen.
function look(view: PersonalAi | undefined, operator: boolean, picked: PersonalWay | undefined) {
  const links = view ? offered(view, operator) : []
  const current = view && personal(view.chat.way) ? view.chat.way : undefined
  const way =
    links.find((link) => link.way === picked)?.way ??
    current ??
    links.find((link) => link.connected)?.way ??
    ways[0]
  return { links, current, way }
}
function joiningPlan(link: Link | undefined, begun: PersonalWay | undefined, settled: boolean) {
  return !!link && begun === link.way && link.connected && link.reason === 'signed_out' && !settled
}

function useFirst(now: boolean, run: () => void) {
  const latest = useRef(run)
  useEffect(() => {
    latest.current = run
  })
  useEffect(() => {
    if (now) latest.current()
  }, [now])
}
function useSettled(joining: boolean, end: () => void) {
  const latest = useRef(end)
  useEffect(() => {
    if (!joining) return
    const timer = window.setTimeout(() => latest.current(), settling)
    return () => window.clearTimeout(timer)
  }, [joining])
}

const onScreen = (open: AiFrame | undefined, links: readonly Link[], onlyLinked: boolean) =>
  !!open && !(onlyLinked && open === 'card' && !links.some((item) => item.connected))

type Work = 'code' | 'chatgpt' | 'key' | 'check' | 'cut' | 'use'
export type AiFrame = 'card' | 'window'
// `wanted`: this place uses it now. `frame`: how the connection is on screen from the start.
// `onlyLinked`: the card is only there while something is connected, so it never asks for a code.
export function useAiControl(
  site: Site | undefined,
  wanted = true,
  frame?: AiFrame,
  onlyLinked = false,
) {
  const enabled = useAi() && wanted
  const { data } = useSessionPage()
  const { session } = data.identity
  // Back from ChatGPT in the same tab, the result opens where the person left.
  const [asked, show] = useState<AiFrame | undefined>(frame ?? (returned() ? 'window' : undefined))
  const open = enabled ? asked : undefined
  const [back] = useState(takeReturn)
  const [picked, setPicked] = useState<PersonalWay | undefined>(
    back === undefined ? undefined : 'chatgpt_plan',
  )
  const [problem, setProblem] = useState<Label | undefined>(
    back && back !== 'connected' ? refusal(back) : undefined,
  )
  // Connecting began here, so the new one is also used as soon as it is ready.
  const [begun, begin] = useState<PersonalWay | undefined>(
    back === 'connected' ? 'chatgpt_plan' : undefined,
  )
  const [code, setCode] = useState<z.infer<typeof StarterPairing>>()
  const [busy, work] = useState<Work>()
  const [cutting, cut] = useState(false)
  const [settled, settle] = useState(false)
  const expired = useExpired(code?.expiresAt ?? 0)

  const shown = useRef<PersonalWay>('claude_computer')
  const { view, error, refetch, state } = useAiPayer(site, enabled, ({ ways: links }) => {
    if (!open) return false
    const link = links.find(({ way }) => way === shown.current)
    return !!begun || (!!link?.connected && link.reason !== null)
  })
  const { links, current, way } = look(view, !!data.directory?.operator, picked)
  useEffect(() => {
    shown.current = way
  }, [way])
  const link = links.find((item) => item.way === way)
  const computer = links.some(
    (item) => item.way === 'claude_computer' && (item.connected || (!!open && item === link)),
  )
  const starter = useStarter(site, enabled && computer, !!open && !!begun)
  const phone = !code && isPhone()
  const joining = joiningPlan(link, begun, settled)
  const status = !link ? undefined : joining ? 'disconnected' : caseOf(link, starter.data, phone)

  const api = site && aiPayerApi(session, site)
  const reload = async () => {
    await Promise.all([refetch(), computer ? starter.refetch() : undefined])
  }
  const run = (what: Work, action: (to: NonNullable<typeof api>) => Promise<Label | undefined>) => {
    if (busy || !api) return
    work(what)
    setProblem(undefined)
    action(api)
      .then(setProblem, (reason: unknown) => setProblem(errorLabel(reason)))
      .finally(() => work(undefined))
  }
  const fresh = () =>
    run('code', async (to) => {
      settle(false)
      begin('claude_computer')
      setCode(await to.code())
      return undefined
    })

  // The command stands there with the first look. Later ones are asked for.
  const asks = way === 'claude_computer' && (status === 'disconnected' || status === 'expired')
  const idle = !code && !joining && !busy && !problem
  const seen = onScreen(open, links, onlyLinked)
  useFirst(seen && asks && idle && !!starter.data?.reopenCommand, fresh)
  useSettled(joining === true, () => settle(true))

  // Ready. What was connected here is used from now on, whatever was chosen before.
  const arrived = view?.ways.find((item) => item.way === begun && item.connected && !item.reason)?.way
  const choice = view?.chat.way
  useEffect(() => {
    if (!arrived) return
    begin(undefined)
    setCode(undefined)
    setProblem(undefined)
    if (choice === arrived || !site) return
    aiPayerApi(session, site)
      .choose(arrived)
      .then(() => refetch())
      .catch((reason: unknown) => setProblem(errorLabel(reason)))
  }, [arrived])

  const away = enabled && begun === 'chatgpt_plan'
  useEffect(() => {
    if (!away) return
    return onReturn((result) => {
      setProblem(result === 'connected' ? undefined : refusal(result))
      if (result !== 'connected') begin(undefined)
      refetch().catch(() => undefined)
    })
  }, [away, refetch])

  return {
    ...{
      open,
      show,
      view,
      error,
      reload,
      state,
      links,
      link,
      way,
      status,
      phone,
      busy,
      problem,
      cutting,
      joining,
    },
    starter: starter.data,
    code: code && !expired ? code : undefined,
    stale: !!code && expired,
    // Something on the other side is still to happen.
    waiting: begun === way && way !== 'claude_computer' ? !problem : joining === true,
    chosen: current === way,
    pick: (next: PersonalWay) => {
      setPicked(next)
      setProblem(undefined)
      cut(false)
    },
    fresh,
    use: () =>
      run('use', async (to) => {
        await to.choose(way)
        await reload()
        return undefined
      }),
    check: () =>
      run('check', async (to) => {
        // ChatGPT only ends its pause when somebody asks. The answer stands in the next look.
        if (way === 'chatgpt_plan') await to.checkChatgpt().catch(() => undefined)
        const { data: next } = await refetch()
        const now = next?.ways.find((item) => item.way === way)
        return now && now.reason !== null ? 'myStill' : undefined
      }),
    chatgpt: () =>
      run('chatgpt', async (to) => {
        begin('chatgpt_plan')
        try {
          await leaveFor(to.startChatgpt().then(({ url }) => url))
        } catch (reason) {
          begin(undefined)
          throw reason
        }
        return undefined
      }),
    key: (value: string) => {
      const key = GeminiLink.shape.key.safeParse(value.trim()).data
      if (!key) return setProblem('myGeminiForm')
      run('key', async (to) => {
        try {
          // The server keeps one key. A new one takes the place of the one that no longer works.
          if (link?.connected) await to.unlinkGemini()
          await to.linkGemini({ key })
          begin('gemini_key')
          return undefined
        } catch (reason) {
          if (!(reason instanceof RequestError)) throw reason
          if (reason.code === 'invalid_request') return 'myGeminiRefused'
          if (reason.code === 'not_configured') return 'myGeminiModel'
          throw reason
        } finally {
          await refetch()
        }
      })
    },
    cut,
    disconnect: () =>
      run('cut', async (to) => {
        let left: Label | undefined
        if (way === 'gemini_key') await to.unlinkGemini()
        else if (way === 'chatgpt_plan')
          left = (await to.unlinkChatgpt()).revoked ? undefined : 'myRevoke'
        else {
          const device = (await starter.refetch()).data?.device
          if (device) await to.removeStarter(device.id)
          // The choice outlives the computer on the server. Who disconnects here gives it up too.
          if (view?.preferred === way) await to.choose(null)
        }
        begin(undefined)
        setCode(undefined)
        cut(false)
        await reload()
        return left
      }),
  }
}
export type AiControl = ReturnType<typeof useAiControl>
