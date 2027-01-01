// The lasting link between one installation and the paying organization in the
// Cloud. The one-day pairings of connect.ts stay readable as history.
import { ModelTextReason } from './reason-enum.ts'
import { z } from 'zod'
import {
  ConnectAgentCall,
  ConnectAgentProfile,
  ConnectAgentReceipt,
  ConnectAgentReply,
} from './connect.ts'
import { CreditTariff } from './supplier-contract.ts'
import { NotificationEvent } from './automation.ts'
import { InvitationReceipt, MailAddress, MailHost, ResetCode } from './mail.ts'
import { HandoverCode } from './site-transfer.ts'
import { TrackingQuery } from './connect-tracking.ts'
import { Preferences } from './settings.ts'

const id = z.uuid().toLowerCase()
const hash = z.string().regex(/^[0-9a-f]{64}$/)
const publicKey = z.string().min(40).max(200)
const cents = z.int().positive().max(2147483647)
const origin = z
  .url({ protocol: /^https?$/ })
  .max(262)
  .refine((value) => URL.parse(value)?.origin === value)
const product = z.string().regex(/^[A-Za-z][A-Za-z0-9._-]{1,63}$/)
const supplier = z.enum(['dataforseo', 'openrouter'])
const usd = z.string().regex(/^(?:0|[1-9]\d{0,5})(?:\.\d{1,18})?$/)
const signature = z.base64url().max(200)

// Installation -> Relay, signed with the new key. `renews` keeps the identity of
// a former link. It counts only with the signature of one of its keys.
export const PairOpen = z.strictObject({
  id,
  installation: id,
  epoch: id,
  publicKey,
  challenge: hash,
  origin,
  renews: z.strictObject({ link: id, keyHash: hash, publicKey, signature }).optional(),
  // The code of an install command. It approves this request in advance.
  ticket: z.string().min(10).max(40).optional(),
})
export type PairOpen = z.infer<typeof PairOpen>
export const PairOpened = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('open'), approveUrl: z.url(), expiresAt: z.int().positive() }),
  z.strictObject({ state: z.enum(['busy', 'unknown']) }),
])

// The payer decides in the browser with a normal cloud session.
export const PairDecision = z.discriminatedUnion('approve', [
  z.strictObject({ approve: z.literal(false) }),
  z.strictObject({
    approve: z.literal(true),
    label: z.string().trim().min(1).max(120),
    monthlyLimit: cents,
    dailyLimit: cents.nullable(),
  }),
])
export type PairDecision = z.infer<typeof PairDecision>
export const PairRequest = z.strictObject({
  id,
  origin,
  createdAt: z.int(),
  expiresAt: z.int(),
  state: z.enum(['open', 'approved', 'denied', 'expired']),
  // The organization that paid for this installation before.
  renews: id.nullable(),
})
export type PairRequest = z.infer<typeof PairRequest>
// decided: another owner was faster. linked: another account pays already.
export const PairOutcome = z.strictObject({
  state: z.enum(['approved', 'denied', 'same', 'decided', 'expired', 'linked', 'invalid', 'conflict']),
})
export type PairOutcome = z.infer<typeof PairOutcome>

// The verifier never leaves the server of the installation before this call.
export const PairCollect = z.strictObject({ id, verifier: z.string().min(43).max(128), publicKey })
export const PairCollected = z.discriminatedUnion('state', [
  z.strictObject({ state: z.enum(['open', 'denied', 'expired', 'ended']) }),
  z.strictObject({
    state: z.literal('approved'),
    id,
    payer: z.string().min(1).max(200),
    label: z.string().min(1).max(120),
    monthlyLimit: cents,
    dailyLimit: cents.nullable(),
  }),
])

// `copied`, `paused` and `restored` stop new purchases only. Purchased data,
// results in transit and settlements are never affected.
export const LinkState = z.enum(['active', 'copied', 'paused', 'restored', 'ended'])
export type LinkState = z.infer<typeof LinkState>
// Why the balance of the payer buys nothing: `held` waits for a payment that is
// disputed or under review, `debt` and `balance` end with the next payment.
export const StopReason = z.enum(['held', 'debt', 'balance'])
export type StopReason = z.infer<typeof StopReason>

// What the supplier allows with the data of one product. The relay signs it.
export const DataRight = z.strictObject({
  link: id,
  product,
  version: z.int().positive(),
  effectiveFrom: z.int().nonnegative(),
  keep: z.boolean(),
  export: z.boolean(),
})
export type DataRight = z.infer<typeof DataRight>
// Ways on which purchased data may leave the installation. The agreement of the
// supplier is with Crawl Foundry, so only the relay knows them. The newest
// statement about a product counts, for all its purchases over this link.
export const DataUse = z.strictObject({
  link: id,
  product,
  at: z.int().positive(),
  // api, mcp, report, export and reuse. A later relay may name more.
  uses: z.array(z.string().regex(/^[a-z]{2,20}$/)).max(20),
  // When the agreement ends, as far as it is known now.
  until: z.int().positive().nullable(),
})
export type DataUse = z.infer<typeof DataUse>

// Every call after the pairing. The envelope {link, installation, key, epoch,
// nonce, at, call} is signed, the reply is signed with a pinned relay key.
//
// An order reserves one maximum and may send several supplier requests, its
// parts. The installation builds each request itself, the relay checks it
// against its catalogue. Operation and part are chosen before the first attempt
// and stored, so any repetition returns the first result and never buys twice.
const operation = id
// One order of AI answers covers a whole run: every question, model and repetition.
export const maxParts = 2000
const part = z.int().min(1).max(maxParts)
export const AgentAnswer = ConnectAgentReply.options[2].shape.turn
  .unwrap()
  .shape.reply.unwrap()
  .extend({ spentCents: z.int().min(0).max(500) })

// 1 report, 2 audit, 3 job, 4 operator, 5 low balance. No access or delivery links.
export const ConnectMail = z.strictObject({
  action: z.literal('mail'),
  event: id,
  lastAttempt: z.literal(true).optional(),
  template: z.literal([1, 2, 3, 4, 5]),
  language: z.enum(['de', 'en']),
})
export type ConnectMail = z.infer<typeof ConnectMail>
export const ConnectMailReply = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('sent') }),
  z.strictObject({ state: z.literal('pending') }),
  z.strictObject({
    state: z.literal('refused'),
    reason: z.enum(['mail_unavailable', 'forbidden', 'limit_reached', 'rejected']),
  }),
])
export type ConnectMailReply = z.infer<typeof ConnectMailReply>

export const QuestionPlatform = z.enum(['google', 'chat_gpt'])
export type QuestionPlatform = z.infer<typeof QuestionPlatform>
export const QuestionMarket = Preferences.pick({ market: true, language: true }).extend({
  platforms: z.array(QuestionPlatform).min(1).max(2),
})
export type QuestionMarket = z.infer<typeof QuestionMarket>
export const QuestionSourceQuery = z.strictObject({
  ai: z.boolean().optional().describe('Include AI markets. Requires AI visibility read access.'),
})
export const QuestionSources = z.strictObject({
  aiUnavailable: z.enum(['not_configured', 'unavailable']).optional(),
  googleQuestions: z.boolean(),
  aiMarkets: z
    .array(QuestionMarket)
    .max(Preferences.shape.market.options.length * Preferences.shape.language.options.length),
})
export type QuestionSources = z.infer<typeof QuestionSources>
export const ConnectMailTemplate = z.enum([
  'code',
  'reset',
  'address',
  'known',
  'taken',
  'changed',
  'resetAsked',
  'test',
])
export type ConnectMailTemplate = z.infer<typeof ConnectMailTemplate>
// Older clients validate the account list strictly. Negotiate links separately.
export const LinkTemplate = z.enum(['invite', 'handover', 'received'])
export const AlertTemplate = z.enum(['alert', 'digest'])
export const AlertContent = z.strictObject({
  type: NotificationEvent,
  domain: z
    .string()
    .regex(/^[a-z0-9.-]+$/)
    .pipe(MailHost)
    .refine(
      (host) => /\.[a-z][a-z0-9-]+$/.test(host) && host.split('.').every((part) => part.length <= 63),
    ),
  count: z.int().positive().max(2147483647),
  originHash: hash.optional(),
})
export { ReportConsent } from './mail.ts'
export const ReportTarget = z.strictObject({
  organization: id,
  domain: AlertContent.shape.domain.refine((value) => value.length <= 100),
  originHash: hash,
  to: MailAddress,
})
export type ReportTarget = z.infer<typeof ReportTarget>
export const ReportReceipt = z.enum(['missing', 'sent', 'rejected', 'unclear'])
export const ReportOffer = z.strictObject({
  templates: z
    .tuple([z.literal('confirm'), z.literal('report')])
    .or(z.tuple([]))
    .default([]),
})
export const ConnectMailKinds = z.strictObject({
  templates: z.array(AlertTemplate).max(2),
  limits: z.strictObject({
    accounts: z.int().nonnegative(),
    alerts: z.int().nonnegative().optional(),
    invitations: z.int().nonnegative(),
    notices: z.int().nonnegative(),
  }),
})
export const DeliveryTemplate = z.enum([
  ...ConnectMailTemplate.options,
  ...LinkTemplate.options,
  ...AlertTemplate.options,
])
export type DeliveryTemplate = z.infer<typeof DeliveryTemplate>
export const OriginOffer = z.strictObject({
  verified: z.boolean(),
  templates: z.array(LinkTemplate).max(3),
})
export const OriginProof = z.strictObject({ signature: z.base64url().length(86) })
export const originPath = '/.well-known/crawl-foundry-origin'
const delivery = z.strictObject({
  action: z.literal('mail-send'),
  event: id,
  to: z.string().trim().pipe(MailAddress),
  language: ConnectMail.shape.language,
})
const withCode = ConnectMailTemplate.extract(['code', 'reset', 'address'])
const linked = delivery.extend({ originHash: hash })
const customer = delivery.extend(ReportTarget.shape)
export const ConnectMailSend = z.discriminatedUnion('template', [
  customer.extend({ template: z.literal('confirm') }),
  customer.extend({
    template: z.literal('report'),
    linkId: z.string().regex(/^[A-Za-z0-9_-]{12}$/),
    token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  }),
  delivery.extend({ ...AlertContent.shape, template: z.literal('alert'), count: z.literal(1) }),
  delivery.extend({ ...AlertContent.shape, template: z.literal('digest') }),
  linked.extend({ template: z.literal('invite'), token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }),
  linked.extend({ template: z.literal('handover'), token: HandoverCode }),
  linked.extend({ template: z.literal('received') }),
  delivery.extend({ template: z.literal('reset'), code: ResetCode }),
  delivery.extend({ template: withCode.exclude(['reset']), code: z.string().regex(/^\d{6}$/) }),
  delivery.extend({ template: ConnectMailTemplate.exclude(withCode.options) }),
])
export type ConnectMailSend = z.infer<typeof ConnectMailSend>
export const ConnectMailSendReply = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('unclear') }),
  z.strictObject({ state: z.literal('pending') }),
  z.strictObject({ state: z.literal('sent') }),
  z.strictObject({
    state: z.literal('refused'),
    reason: z
      .enum(['blocked', 'limit', 'recipient_limit', 'paused', 'unavailable', 'confirmation_pending'])
      .optional(),
  }),
])
export type ConnectMailSendReply = z.infer<typeof ConnectMailSendReply>
export const ConnectMailReady = z.strictObject({
  ready: z.boolean(),
  templates: z.array(ConnectMailTemplate).max(ConnectMailTemplate.options.length),
})
export type ConnectMailReady = z.infer<typeof ConnectMailReady>

export const LinkCall = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('status'),
    confirmedEpoch: z.boolean().optional(),
    catalogue: z.literal(2).optional(),
  }),
  // Its own call, because neither side accepts a field it does not know. A relay
  // from before answers 400, an installation from before never asks.
  z.strictObject({ action: z.literal('uses') }),
  z.strictObject({ action: z.literal('ranking') }),
  z.strictObject({ action: z.literal('agent-models'), files: z.literal(true).optional() }),
  z.strictObject({ action: z.literal('question-sources'), ai: z.boolean() }),
  z.strictObject({ action: z.literal('question-model') }),
  ConnectAgentCall.options[1], // agent-turn
  z.strictObject({ action: z.literal('mail-kinds') }),
  z.strictObject({ action: z.literal('mail-reports') }),
  ReportTarget.extend({ action: z.literal('mail-consent') }),
  z.strictObject({ action: z.literal('mail-receipt'), event: id }),
  // Without negotiation the original clients require a bare boolean.
  z.strictObject({ action: z.literal('mail-ready'), templates: z.literal(true).optional() }),
  z.strictObject({ action: z.literal('origin'), origin }),
  z.strictObject({ action: z.literal('mail-answer'), receipt: InvitationReceipt }),
  ConnectMailSend,
  z.strictObject({ action: z.literal('tracking'), query: TrackingQuery }),
  ConnectMail,
  z.strictObject({ action: z.literal('rotate'), publicKey }),
  z.strictObject({ action: z.literal('leave') }),
  z.strictObject({
    action: z.literal('price'),
    usd: z.array(usd).min(1).max(50),
    knowledgeParts: z.literal(50).optional(),
  }),
  z.strictObject({
    action: z.literal('open'),
    operation,
    product,
    supplier: supplier.or(z.literal('seranking')),
    agent: ConnectAgentProfile.optional(),
    credits: z.int().positive().max(5000000).optional(),
    usd,
    maximumCents: cents,
    priceVersion: z.int().positive(),
  }),
  z.strictObject({
    action: z.literal('send'),
    operation,
    part,
    path: z.string().max(100),
    body: z.unknown(),
    reasons: z.literal(true).optional(),
  }),
  // Without `reasons` the reply of a failed part stays as older clients know it.
  z.strictObject({
    action: z.literal('fetch'),
    operation,
    part,
    reasons: z.literal(true).optional(),
  }),
  // A finished supplier task of this order. Free, as often as needed.
  z.strictObject({ action: z.literal('read'), operation, part, task: z.guid().toLowerCase() }),
  // Everything is stored. The relay books the real price and removes its copy.
  z.strictObject({ action: z.literal('close'), operation, savedQuestion: z.literal(true).optional() }),
])
export type LinkCall = z.infer<typeof LinkCall>
export const LinkStatus = z.strictObject({
  ranking: CreditTariff.optional(),
  state: LinkState,
  // The relay's clock. The installation corrects its own time stamps with it.
  at: z.int().positive(),
  availableCents: z.int().nonnegative().nullable(),
  stopped: StopReason.nullable(),
  // Opens the top-up page of the payer. The relay builds it, because the name in
  // the address may change. The installation accepts only the fixed cloud origin.
  fundsUrl: z.url({ protocol: /^https$/ }).max(500),
  monthlyLimit: cents.nullable(),
  dailyLimit: cents.nullable(),
  monthCents: z.int().nonnegative(),
  // What Crawl Foundry can still sell this month, at sales prices. null: other
  // limits are tighter, so ours stays private. 0: nothing is sold now.
  sellableCents: z.int().nonnegative().nullable(),
  // AI visibility has two suppliers: one for Google, one for the models.
  products: z.array(z.strictObject({ product, supplier, blocked: z.boolean() })).max(100),
  rights: z.array(z.strictObject({ right: DataRight, signature })).max(500),
  // Euro per US dollar of supplier price with everything included. Rounded up
  // once per order it gives the exact price. null: nothing is sold now.
  tariff: z
    .strictObject({
      priceVersion: z.int().positive(),
      eurPerUsd: z.string().regex(/^(?:0|[1-9]\d{0,2})(?:\.\d{1,6})?$/),
      validUntil: z.int().positive(),
    })
    .nullable(),
  nextRelayKey: publicKey.nullable(),
})
export type LinkStatus = z.infer<typeof LinkStatus>
export const LinkUses = z.strictObject({
  uses: z.array(z.strictObject({ use: DataUse, signature })).max(100),
})
export type LinkUses = z.infer<typeof LinkUses>

export const Envelope = z.strictObject({
  link: id,
  installation: id,
  key: hash,
  epoch: id,
  nonce: id,
  at: z.int().positive(),
  call: LinkCall,
})
export type Envelope = z.infer<typeof Envelope>
export const SignedCall = z.strictObject({ envelope: Envelope, signature })
export const PairCall = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('open'), pair: PairOpen, signature }),
  z.strictObject({ action: z.literal('collect'), pair: PairCollect, signature }),
])
export const SignedReply = z.strictObject({
  reply: z.strictObject({ nonce: id, at: z.int().positive(), body: z.unknown() }),
  key: hash,
  signature,
})
export type SignedReply = z.infer<typeof SignedReply>

// `price`: the price changed, ask again. `limit`: of this link or of the organization that pays.
// `blocked`: this product is not for sale now. `link`: see the link state.
export const RefusalReason = z.enum([
  'price',
  'limit',
  'balance',
  'blocked',
  'link',
  'closed',
  'budget',
  'unknown',
  'changed',
  'invalid',
  'supplier',
  'busy',
])
export type RefusalReason = z.infer<typeof RefusalReason>
const refused = z.strictObject({ state: z.literal('refused'), reason: RefusalReason })
export const PriceReply = z.strictObject({
  knowledgeParts: z.literal(50).optional(),
  priceVersion: z.int().positive(),
  maximumCents: z.array(z.int().nonnegative()),
  expiresAt: z.int().positive(),
})
export const OpenReply = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('open') }),
  refused,
])
export const PartReply = z.discriminatedUnion('state', [
  // costUsd: nobody reads it. Services send '0' as long as older installations insist on it.
  z.strictObject({ state: z.literal('answered'), answer: z.string(), costUsd: z.string().optional() }),
  z.strictObject({ state: z.literal('pending') }),
  // Nothing was delivered, so this part costs nothing.
  // `free`: the supplier charged nothing either, so the same request may be sent again.
  z.strictObject({
    state: z.literal('failed'),
    free: z.literal(true).optional(),
    reason: ModelTextReason.optional(),
  }),
  z.strictObject({ state: z.literal('lost'), free: z.literal(true).optional() }),
  refused,
])
export type PartReply = z.infer<typeof PartReply>
export const CloseReply = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.enum(['completed', 'failed', 'unresolved']),
    chargedCents: z.int().nonnegative(),
    saleId: id,
    agent: ConnectAgentReceipt.optional(),
  }),
  z.strictObject({ state: z.literal('pending') }),
  refused,
])

// The installations an organization pays for, managed by its owners.
export const ConnectedInstallation = z.strictObject({
  id,
  label: z.string(),
  origin,
  state: z.enum(['pending', 'active', 'copied', 'paused']),
  monthlyLimit: cents,
  dailyLimit: cents.nullable(),
  seenAt: z.int().nullable(),
  since: z.int(),
  monthCents: z.int().nonnegative(),
})
export type ConnectedInstallation = z.infer<typeof ConnectedInstallation>
export const ConnectedInstallations = z.strictObject({
  at: z.int(),
  stopped: StopReason.nullable(),
  items: z.array(ConnectedInstallation),
})
export type ConnectedInstallations = z.infer<typeof ConnectedInstallations>
// Where the top-up page leads back to. null: no such link of this organization.
export const InstallationOrigin = z.strictObject({ origin: origin.nullable() })
export type InstallationOrigin = z.infer<typeof InstallationOrigin>
export const LinkChange = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('limits'),
    label: z.string().trim().min(1).max(120),
    monthlyLimit: cents,
    dailyLimit: cents.nullable(),
  }),
  z.strictObject({ action: z.enum(['pause', 'resume', 'end']) }),
])
export type LinkChange = z.infer<typeof LinkChange>
export const LinkOutcome = z.strictObject({
  state: z.enum(['changed', 'same', 'ended', 'copied', 'invalid', 'conflict']),
})
export type LinkOutcome = z.infer<typeof LinkOutcome>
export const TicketRequest = z.strictObject({ monthlyLimit: cents })
export const Ticket = z.strictObject({ code: z.string(), expiresAt: z.int() })
export type Ticket = z.infer<typeof Ticket>
