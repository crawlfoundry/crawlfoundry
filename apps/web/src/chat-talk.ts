import { useTexts } from './use-text-draft.ts'
import { useLayoutEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { z } from 'zod'
import {
  chatCursor,
  ChatId,
  type Chat,
  type ChatHistory,
  type ChatOffer,
  type ChatReason,
  type ChatTier,
  type ChatTurn,
  type ChatVote,
} from '@crawlfoundry/contracts/chat'
import { refused, RequestError } from './api-response.ts'
import { chatApi } from './chat-api.ts'
import { answering, merged, resting } from './chat-state.ts'
import { usePage } from './context.ts'

// One conversation about the open website, for the bar and for its page. The answer is made on
// the server and goes on when both close, so this only reads along. Nothing here buys data.

export type Offer = Extract<z.infer<typeof ChatOffer>, { ok: true }>
export type PaidOffer = Extract<Offer, { payer: 'direct' | 'wallet' }>
export type View = { area: string; address: string } | null
type Question = { question: string; tier: ChatTier; area: string; view: View }
// A question that has no answer yet: on its way, waiting for a consent, or refused.
export type Pending = Question & {
  chat?: Chat
  payWith?: 'wallet'
  terms?: Offer | undefined
  refused?: ChatReason
  error?: unknown
}
// The first cursor stands before everything.
const start = { turn: 1, part: 0, textLength: 0 }

function useChatApi() {
  const { data, site } = usePage()
  const { session } = data.identity
  const key = ['chats', session, site.workspaceId, site.accessRevision] as const
  return { api: chatApi(session, site), key }
}

// The own conversations about this website, the newest first.
export function usePastChats() {
  const { api, key } = useChatApi()
  return useQuery({ queryKey: key, queryFn: () => api.list(), gcTime: 0, retry: false })
}

export function useTalk({
  id,
  keep,
}: {
  id: ChatId | undefined
  keep: (id: ChatId | undefined) => void
}) {
  const { api, key } = useChatApi()
  const cache = useQueryClient()
  const current = useRef(api)
  const [history, setHistory] = useState<ChatHistory>()
  const texts = useTexts()
  const field = (chat?: ChatId) => texts.field('chat', chat)
  const [draft, setDraft] = useState(() => field(id).read() ?? '')
  const write = (value: string) => {
    field(id).write(value)
    setDraft(value)
  }
  const [depth, choose] = useState<ChatTier>()
  const [along, take] = useState(true)
  const target = useRef(id)
  const sending = useRef<AbortController>(undefined)
  const [round, read] = useState(0)
  const [busy, work] = useState(false)
  const [pending, wait] = useState<Pending>()
  const [lost, lose] = useState<unknown>()
  const [revoked, revoke] = useState<ChatReason>()
  // A question whose receipt was lost, until the conversation shows whether it arrived.
  const doubt = useRef<{ chat: ChatId; number: number; question: string }>(undefined)
  const reset = () => {
    sending.current?.abort()
    sending.current = undefined
    doubt.current = undefined
    setHistory(undefined)
    setDraft('')
    work(false)
    wait(undefined)
    lose(undefined)
    revoke(undefined)
  }
  useLayoutEffect(() => {
    current.current = api
  })
  useLayoutEffect(() => {
    if (target.current !== id) {
      reset()
      setDraft(field(id).read() ?? '')
    }
    target.current = id
  }, [id])
  useLayoutEffect(
    () => () => {
      target.current = undefined
      sending.current?.abort()
    },
    [],
  )

  useLayoutEffect(() => {
    if (!id) return
    const end = new AbortController()
    const { signal } = end
    const follow = async () => {
      const first = await current.current.read(id, signal)
      if (signal.aborted) return
      setHistory(first)
      revoke(undefined)
      lose(undefined)
      if (!answering(first.turns.at(-1))) return
      await current.current.stream(
        id,
        chatCursor(first, start),
        (event) => {
          if (signal.aborted) return
          if (event.type === 'revoked') {
            reset()
            revoke(event.reason)
          }
          if (event.type !== 'change') return
          setHistory((last) => (last ? merged(last, event.history) : event.history))
          if (!answering(event.history.turns.at(-1))) end.abort()
        },
        signal,
      )
    }
    follow().catch((error: unknown) => {
      if (signal.aborted) return
      if (refused(error)) reset()
      lose(error)
    })
    return () => end.abort()
  }, [id, round])

  const own = id && history?.chat.id === id ? history : undefined
  const listed = () => cache.invalidateQueries({ queryKey: key })
  const begin = async ({ question, area, tier }: Question, signal: AbortSignal) => {
    const made = await api.create({ title: question.slice(0, 200).trim(), area, tier })
    signal.throwIfAborted()
    if (made.ok) {
      field(id).clear()
      field(made.chat.id).write(question)
      target.current = made.chat.id
      keep(made.chat.id)
    }
    return made
  }
  const arrived = async (signal: AbortSignal) => {
    const missing = doubt.current
    if (!missing) return false
    const { turns } = await api.read(missing.chat, signal)
    signal.throwIfAborted()
    const turn = turns.find((turn) => turn.number === missing.number)
    if (!turn) return false
    doubt.current = undefined
    if (turn.question !== missing.question) {
      read((n) => n + 1)
      throw new RequestError('conflict')
    }
    return true
  }
  const deliver = async (chat: Chat, terms: Offer, input: Pending, signal: AbortSignal) => {
    const { question, view, payWith } = input
    const { number } = terms
    const proof =
      terms.payer === null
        ? { priceReceipt: terms.priceReceipt, stamp: terms.stamp }
        : {
            priceReceipt: terms.priceReceipt,
            ...(terms.payer === 'wallet' &&
              terms.approvalRequired && {
                wallet: { approved: true as const, maximumCents: terms.maximumCents },
              }),
          }
    try {
      const answer = await api.ask(chat.id, {
        question,
        view,
        number,
        way: terms.way,
        ...(payWith && { payWith }),
        ...proof,
      })
      if (!answer.ok) return answer.reason
      signal.throwIfAborted()
      setHistory((last) => {
        if (last?.chat.id !== chat.id || last.turns.length >= number) return last
        return { ...last, turns: [...last.turns, answer.turn] }
      })
    } catch (error) {
      // The question may have arrived although its receipt did not. It is never sent twice.
      signal.throwIfAborted()
      doubt.current = { chat: chat.id, number, question }
      if (!(await arrived(signal).catch(() => false))) throw error
    }
    signal.throwIfAborted()
    await listed()
    return undefined
  }
  // What came of a step: nothing more to wait for, or the question with what stands in its way.
  const attempt = (
    asked: Pending,
    run: (signal: AbortSignal) => Promise<Partial<Pending> | undefined>,
  ) => {
    if (busy || sending.current) return
    const controller = new AbortController()
    sending.current = controller
    const { signal } = controller
    if (!draft || draft.trim() === asked.question) {
      field(id).write(asked.question)
      setDraft('')
    }
    work(true)
    revoke(undefined)
    wait(asked)
    run(signal)
      .then((next) => {
        if (signal.aborted) return
        wait(next && { ...asked, ...next })
        if (!next) {
          const saved = field(target.current)
          if (saved.read()?.trim() === asked.question) saved.clear()
          read((n) => n + 1)
        }
      })
      .catch((error: unknown) => {
        if (!signal.aborted) wait({ ...asked, terms: undefined, error })
      })
      .finally(() => {
        if (signal.aborted) return
        sending.current = undefined
        work(false)
      })
  }
  const finish = async (chat: Chat, terms: Offer, question: Pending, signal: AbortSignal) => {
    signal.throwIfAborted()
    const refused = await deliver(chat, terms, question, signal)
    return refused && { chat, refused }
  }

  return {
    history: own,
    waiting: !!id && !own && lost === undefined && !revoked,
    ...{ busy, pending, revoked, lost, draft, write, depth, choose, along, take },
    reload: () => read((n) => n + 1),
    // payWith: this one question from the balance, although an own AI is chosen.
    ask: (question: Question, anew = false, payWith?: 'wallet') =>
      attempt({ ...question, ...(payWith && { payWith }) }, async (signal) => {
        if (doubt.current?.question === question.question && (await arrived(signal))) return undefined
        signal.throwIfAborted()
        let chat = anew ? undefined : own?.chat
        let refused: ChatReason | undefined
        // A conversation that rested is closed. The next question begins another one.
        for (let round = 0; round < 2; round += 1) {
          if (!chat) {
            const made = await begin(question, signal)
            if (!made.ok) return { refused: made.reason }
            chat = made.chat
          }
          const terms = await api.quote(chat.id, payWith)
          signal.throwIfAborted()
          if (terms.ok) {
            // A second tab may have used this turn, including its wallet consent.
            const expected = chat.id === own?.chat.id ? own.turns.length + 1 : 1
            if (terms.number !== expected) {
              read((n) => n + 1)
              throw new RequestError('conflict')
            }
            doubt.current = undefined
            // From the balance one consent covers the conversation, and the server keeps it. Next to
            // an own AI, for an own account and for what Google bills, every question asks.
            const agreed =
              terms.payer === null
                ? !terms.google
                : terms.payer === 'wallet' && !terms.approvalRequired && !payWith
            return agreed ? finish(chat, terms, question, signal) : { chat, terms }
          }
          refused = terms.reason
          if (refused !== 'limit_reached' || chat !== own?.chat || !resting(own)) break
          chat = undefined
        }
        return { ...(chat && { chat }), refused: refused ?? 'unavailable' }
      }),
    pay: () => {
      const { chat, terms } = pending ?? {}
      if (!pending || !chat || !terms) return
      attempt(pending, async (signal) => {
        const next = await finish(chat, terms, pending, signal)
        return next && { ...next, terms: undefined }
      })
    },
    withdraw: () => {
      wait(undefined)
      // A conversation in which nothing was asked leaves nothing behind.
      if (!pending?.chat || own?.turns.length) return
      field(pending.chat.id).clear()
      field().write(draft || pending.question)
      target.current = undefined
      setHistory(undefined)
      keep(undefined)
      api.remove(pending.chat.id, true).then(listed, () => undefined)
    },
    stop: async ({ chatId, id, generation }: ChatTurn) => {
      const answer = await api.stop(chatId, id, generation)
      if (target.current === chatId) read((n) => n + 1)
      return answer.ok
    },
    vote: async ({ chatId, id }: ChatTurn, vote: z.infer<typeof ChatVote>) => {
      const answer = await api.vote(chatId, id, vote)
      if (answer.ok)
        setHistory(
          (last) =>
            last && {
              ...last,
              turns: last.turns.map((turn) => (turn.id === id ? { ...turn, ...vote } : turn)),
            },
        )
      return answer.ok
    },
    remove: async (chat: ChatId) => {
      const answer = await api.remove(chat)
      if (!answer.ok) return false
      field(chat).clear()
      if (target.current === chat) {
        reset()
        keep(undefined)
      }
      await listed()
      return true
    },
    // Another conversation of the list, or none yet.
    open: (chat: ChatId | undefined) => {
      if (!chat || id !== chat) reset()
      keep(chat)
    },
  }
}
export type Talk = ReturnType<typeof useTalk>

const kept = (key: string) => ChatId.safeParse(sessionStorage.getItem(key)).data
// Which conversation the bar shows. It belongs to the tab, the person and the website. fresh: a
// question that opened the bar begins a new one.
export function useKeptChat(fresh = false) {
  const { data, site } = usePage()
  const key = `cf.chat.${data.identity.subject}.${site.workspaceId}`
  const [id, setId] = useState(() => (fresh ? undefined : kept(key)))
  const keep = (next: ChatId | undefined) => {
    setId(next)
    if (next) sessionStorage.setItem(key, next)
    else sessionStorage.removeItem(key)
  }
  return { id, keep }
}
