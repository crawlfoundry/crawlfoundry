// The side of the installation. Pairing, signed calls and a Transport that the
// existing supplier adapters use unchanged.
import type { TextRequest } from './texts.ts'
import { randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  CloseReply,
  ConnectMailReply,
  ConnectMailReady,
  ConnectMailKinds,
  ReportConsent,
  ReportOffer,
  ReportReceipt,
  type ReportTarget,
  OriginOffer,
  ConnectMailSendReply,
  type ConnectMailSend,
  type ConnectMail,
  LinkStatus,
  LinkUses,
  OpenReply,
  PairCollected,
  PairOpened,
  PartReply,
  PriceReply,
  QuestionSources,
  SignedReply,
  type LinkCall,
  type RefusalReason,
} from '@crawlfoundry/contracts/connect-link'
import { PlatformCatalog } from '@crawlfoundry/contracts/agent-model-catalog'
import { TrackingReply, type TrackingQuery } from '@crawlfoundry/contracts/connect-tracking'
import { CreditTariff } from '@crawlfoundry/contracts/supplier-contract'
import { digest } from '../digest.ts'
import { ProviderError, Unsettled, type PartReason } from '../fault.ts'
import {
  apiRoot,
  mapsResultRoot,
  resultRoot,
  reviewsResultRoot,
} from '../providers/dataforseo-products.ts'
import type { Transport } from '../providers/provider-http.ts'
import { contexts, keyHash, signed, verified, type Identity } from './signature.ts'

export const chatUrl = 'https://openrouter.ai/api/v1/chat/completions'
export type Post = (
  path: '/v1/pair' | '/v1/link',
  body: unknown,
  signal?: AbortSignal,
) => Promise<{ status: number; body: unknown }>
type Pinned = { publicKey: string }[]
export class RelayUnavailable extends Error {}
class UnsupportedCall extends RelayUnavailable {}
export class RelayRefused extends ProviderError {
  readonly reason: RefusalReason
  constructor(reason: RefusalReason) {
    super('access')
    this.reason = reason
  }
}
export const partReason = (reply: Exclude<PartReply, { state: 'answered' }>): PartReason => {
  if (reply.state === 'failed') return reply.free ? 'failed' : 'charged'
  if (reply.state !== 'refused') return reply.state
  return reply.reason === 'busy' || reply.reason === 'supplier' ? 'busy' : 'closed'
}

function opened(pinned: Pinned, nonce: string, { status, body }: { status: number; body: unknown }) {
  // Without a valid signature nothing in a reply counts, not even a refusal.
  if (status === 400) throw new UnsupportedCall('400')
  if (status !== 200) throw new RelayUnavailable(String(status))
  const { reply, key, signature } = SignedReply.parse(body)
  const pin = pinned.find((p) => keyHash(p.publicKey) === key)
  if (!pin || reply.nonce !== nonce || !verified(pin.publicKey, contexts.reply, reply, signature))
    throw new RelayUnavailable('untrusted reply')
  return reply
}

export function pairing(
  post: Post,
  pinned: Pinned,
  me: { installation: string; epoch: string; origin: string; ticket?: string },
  key: Identity,
  former?: { link: string; key: Identity },
  // A started request continues after a restart of the installation.
  started?: { id: string; verifier: string },
) {
  const id = started?.id ?? randomUUID()
  // Stays on the server of the installation until the decision is collected.
  const verifier = started?.verifier ?? randomBytes(32).toString('base64url')
  const pair = {
    id,
    ...me,
    publicKey: key.publicKey,
    challenge: digest(verifier),
    ...(former && {
      renews: {
        link: former.link,
        keyHash: former.key.keyHash,
        publicKey: former.key.publicKey,
        signature: signed(former.key, contexts.renew, [id, former.link, key.publicKey]),
      },
    }),
  }
  return {
    id,
    verifier,
    open: async () =>
      PairOpened.parse(
        opened(
          pinned,
          id,
          await post('/v1/pair', { action: 'open', pair, signature: signed(key, contexts.pair, pair) }),
        ).body,
      ),
    collect: async () => {
      const body = { id, verifier, publicKey: key.publicKey }
      return PairCollected.parse(
        opened(
          pinned,
          id,
          await post('/v1/pair', {
            action: 'collect',
            pair: body,
            signature: signed(key, contexts.pair, body),
          }),
        ).body,
      )
    },
  }
}

export function linkClient(
  post: Post,
  pinned: Pinned,
  link: { link: string; installation: string; epoch: string; key: Identity },
  { clock = Date.now, wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms)) } = {},
) {
  let skew = 0
  async function call<T>(schema: z.ZodType<T>, action: LinkCall, signal?: AbortSignal): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) throw new RelayUnavailable('timeout')
      const envelope = {
        link: link.link,
        installation: link.installation,
        key: link.key.keyHash,
        epoch: link.epoch,
        nonce: randomUUID(),
        at: clock() + skew,
        call: action,
      }
      const reply = opened(
        pinned,
        envelope.nonce,
        await post(
          '/v1/link',
          { envelope, signature: signed(link.key, contexts.call, envelope) },
          signal,
        ),
      )
      if (attempt === 0 && z.object({ state: z.literal('clock') }).safeParse(reply.body).success) {
        skew = reply.at - clock()
        continue
      }
      return schema.parse(reply.body)
    }
  }
  // A lost connection says nothing about the purchase. The same call finds out.
  // `again` is asked before each repetition, because the first try may never have arrived.
  async function patient<T>(work: () => Promise<T>, again?: () => Promise<boolean>): Promise<T> {
    for (let attempt = 0; ; attempt++)
      try {
        return await work()
      } catch (error) {
        if (!(error instanceof RelayUnavailable) || attempt >= 5) throw error
        await wait(500 * 2 ** attempt)
        if (again && !(await again())) throw error
      }
  }
  // An older service refuses the unknown field before it looks at the request.
  async function reasoned(action: Extract<LinkCall, { action: 'send' | 'fetch' }>) {
    try {
      return await call(PartReply, { ...action, reasons: true })
    } catch (error) {
      if (!(error instanceof UnsupportedCall)) throw error
      return call(PartReply, action)
    }
  }
  // A service up to 0.0.6 does not know `resolve_goto_urls` and refuses the part before it stores
  // or sends anything. The same part without the option is then the first one it accepts. Once that
  // part is stored, a repetition is `changed` until it leaves the option out as well.
  async function sent(action: Extract<LinkCall, { action: 'send' | 'read' }>) {
    const reply = await call(PartReply, action)
    if (action.action !== 'send' || reply.state !== 'refused') return reply
    if (reply.reason !== 'invalid' && reply.reason !== 'changed') return reply
    const body = JSON.stringify(action.body)
    if (!body.includes('"resolve_goto_urls":true')) return reply
    const plain: unknown = JSON.parse(body, (key, value: unknown) =>
      key === 'resolve_goto_urls' ? undefined : value,
    )
    return call(PartReply, { ...action, body: plain })
  }
  const state = z.object({ state: z.string() })
  return {
    status: async (confirmedEpoch = false, signal?: AbortSignal) => {
      const request = { action: 'status' as const, ...(confirmedEpoch && { confirmedEpoch }) }
      try {
        return await call(LinkStatus, { ...request, catalogue: 2 }, signal)
      } catch (error) {
        if (!(error instanceof UnsupportedCall)) throw error
        return call(LinkStatus, request, signal)
      }
    },
    origin: (origin: string): Promise<z.infer<typeof OriginOffer>> =>
      call(OriginOffer, { action: 'origin', origin }, AbortSignal.timeout(6000)).catch(
        (error: unknown) => {
          if (error instanceof UnsupportedCall) return { verified: false, templates: [] }
          throw error
        },
      ),
    mailReports: () =>
      call(ReportOffer.nullable(), { action: 'mail-reports' }).catch((error: unknown) => {
        if (error instanceof UnsupportedCall) return { templates: [] }
        throw error
      }),
    mailReceipt: (event: string) => call(ReportReceipt.nullable(), { action: 'mail-receipt', event }),
    mailConsent: (target: ReportTarget) =>
      call(ReportConsent.nullable(), { ...target, action: 'mail-consent' }),
    mailKinds: () =>
      call(ConnectMailKinds.nullable(), { action: 'mail-kinds' }).catch((error: unknown) => {
        if (error instanceof UnsupportedCall) return { templates: [] }
        throw error
      }),
    mailReady: () => call(z.boolean(), { action: 'mail-ready' }),
    questionSources: (ai: boolean, signal?: AbortSignal) =>
      call(QuestionSources.nullable(), { action: 'question-sources', ai }, signal).catch(
        (error: unknown) => {
          if (error instanceof UnsupportedCall) return null
          throw error
        },
      ),
    mailTemplates: async () => {
      try {
        const offer = await call(
          ConnectMailReady.extend({
            templates: ConnectMailReady.shape.templates.default([]),
          }).or(z.boolean()),
          {
            action: 'mail-ready',
            templates: true,
          },
        )
        return typeof offer === 'boolean' ? { ready: offer, templates: [] } : offer
      } catch (error) {
        if (!(error instanceof UnsupportedCall)) throw error
        return {
          ready: await call(z.boolean(), { action: 'mail-ready' }).catch(() => false),
          templates: [],
        }
      }
    },
    mailAnswer: (receipt: string) =>
      call(z.boolean(), { action: 'mail-answer', receipt }, AbortSignal.timeout(4000)),
    mailSend: (message: ConnectMailSend) => call(ConnectMailSendReply, message),
    tracking: (query: TrackingQuery, signal?: AbortSignal) =>
      call(TrackingReply.nullable(), { action: 'tracking', query }, signal),
    mail: (notice: ConnectMail) => call(ConnectMailReply, notice),
    agentModels: (signal?: AbortSignal, files?: true) =>
      call(
        PlatformCatalog.nullable(),
        { action: 'agent-models', ...(files && { files }) },
        signal,
      ).catch((error: unknown) => {
        if (error instanceof UnsupportedCall) return null
        throw error
      }),
    questionModel: (signal?: AbortSignal) =>
      call(PlatformCatalog.nullable(), { action: 'question-model' }, signal).catch((error: unknown) => {
        if (error instanceof UnsupportedCall) return null
        throw error
      }),
    ranking: () => call(CreditTariff.nullable(), { action: 'ranking' }),
    uses: () => call(LinkUses, { action: 'uses' }),
    rotate: async (next: Identity) =>
      (await call(state, { action: 'rotate', publicKey: next.publicKey })).state,
    leave: async (signal?: AbortSignal) => (await call(state, { action: 'leave' }, signal)).state,
    price: (usd: string[], signal?: AbortSignal, knowledgeParts?: 50) =>
      call(
        z.union([PriceReply, OpenReply]),
        { action: 'price', usd, ...(knowledgeParts && { knowledgeParts }) },
        signal,
      ),
    open: (order: Omit<Extract<LinkCall, { action: 'open' }>, 'action'>) =>
      patient(() => call(OpenReply, { action: 'open', ...order })),
    close: (operation: string, savedQuestion = false) =>
      patient(() =>
        call(CloseReply, {
          action: 'close',
          operation,
          ...(savedQuestion && { savedQuestion: true as const }),
        }),
      ),
    agentTurn: (turn: Extract<LinkCall, { action: 'agent-turn' }>) => call(PartReply, turn),
    sendText: (operation: string, path: TextRequest['path'], body: unknown, part = 1) =>
      reasoned({ action: 'send', operation, part, path, body }),
    part: (
      action: Extract<LinkCall, { action: 'send' | 'fetch' | 'read' }>,
      again?: () => Promise<boolean>,
    ) => patient(() => (action.action === 'fetch' ? reasoned(action) : sent(action)), again),
    // One paid request per part. `part` is stored by the caller before it sends.
    // Reading a finished search needs the part that submitted it.
    transport(operation: string, part: number, polls = 60, again?: () => Promise<boolean>): Transport {
      return async ({ url, body, method }) => {
        const paid = method === 'POST' && body !== undefined
        const path =
          url === chatUrl
            ? 'chat/completions'
            : url.startsWith(apiRoot)
              ? url.slice(apiRoot.length)
              : null
        const root = [resultRoot, mapsResultRoot, reviewsResultRoot].find((r) => url.startsWith(r))
        if (!path || (!paid && !root)) throw new ProviderError('setup')
        let reply = await this.part(
          paid
            ? { action: 'send', operation, part, path, body: JSON.parse(body) }
            : { action: 'read', operation, part, task: url.slice(root!.length) },
          again,
        )
        for (let i = 0; paid && reply.state === 'pending' && i < polls; i++) {
          await wait(Math.min(1000 * (i + 1), 15_000))
          reply = await this.part({ action: 'fetch', operation, part })
        }
        if (reply.state === 'answered') return reply.answer
        throw reply.state === 'refused'
          ? new RelayRefused(reply.reason)
          : new Unsettled(partReason(reply))
      }
    },
  }
}
