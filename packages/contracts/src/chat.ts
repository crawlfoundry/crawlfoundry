import { z } from 'zod'
import { Frame } from './agent/common.ts'
import { ModelName } from './agent-configuration.ts'
import { AgentModelPrice } from './agent-model-catalog.ts'
import { OrganizationId, Revision, WorkspaceId } from './access.ts'
import { modelPriceFamily, reasonEnum, type FailureFamily } from './reason-enum.ts'

import { AiWay, GoogleInvoice, personal } from './ai-payer.ts'
export const ChatgptStatus = z.strictObject({
  connected: z.boolean(),
  ready: z.boolean(),
  model: ModelName.nullable(),
  reason: z
    .enum([
      'cloud',
      'public_address',
      'operator',
      'setup',
      'quota',
      'daily_limit',
      'ineligible',
      'reconnect',
      'unavailable',
    ])
    .nullable(),
})
export const ChatgptStart = z.strictObject({ url: z.url() })
export const ChatgptModels = z.strictObject({ models: z.array(ModelName) })
export const ChatgptDisconnect = z.strictObject({ revoked: z.boolean() })
export const ChatQuote = z.strictObject({ payWith: z.literal('wallet').optional() })

export const chatLimits = {
  rounds: 8,
  callsPerRound: 4,
  durationMs: 90_000,
  partBytes: 64 * 1024,
  conversationCents: 100,
  organizationMonthlyCents: 2_000,
  retentionDays: 90,
} as const
export const ChatRetention = z.literal([30, chatLimits.retentionDays, 365])
export const ChatSettings = z.strictObject({
  revision: Revision,
  enabled: z.boolean(),
  fast: ModelName,
  deep: ModelName,
  organizationMonthlyCents: z.int().min(1).max(chatLimits.organizationMonthlyCents),
  conversationCents: z.int().min(1).max(chatLimits.conversationCents),
  retentionDays: ChatRetention,
})
export type ChatSettings = z.infer<typeof ChatSettings>
export const ChatOptions = ChatSettings.extend({
  organizationId: OrganizationId,
  models: z.array(ModelName),
  // Those of them that can answer now. Without one a switch would do nothing.
  usable: z.array(ModelName),
  ready: z.strictObject({ fast: z.boolean(), deep: z.boolean() }),
})
export const ChatAvailability = z.strictObject({
  workspaceId: WorkspaceId,
  fast: ModelName.nullable(),
  deep: ModelName.nullable(),
})
export const LocalEndpoint = z.strictObject({
  host: z.ipv4(),
  port: z.int().min(1024).max(65535),
  model: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/),
})
export const LocalChange = z.strictObject({ version: Revision, endpoint: LocalEndpoint.nullable() })
export type LocalChange = z.infer<typeof LocalChange>
export const LocalSetting = LocalChange.extend({ contextTokens: z.int().positive().nullable() })
export const ChatId = z.uuid().toLowerCase().brand<'Chat'>()
export type ChatId = z.infer<typeof ChatId>
export const ChatTurnId = z.uuid().toLowerCase().brand<'ChatTurn'>()
export type ChatTurnId = z.infer<typeof ChatTurnId>
export const ChatTier = z.enum(['fast', 'deep'])
export type ChatTier = z.infer<typeof ChatTier>
export const ChatState = z.enum(['queued', 'running', 'done', 'stopped', 'failed'])
export type ChatState = z.infer<typeof ChatState>
export const chatFailureFamily = {
  ...modelPriceFamily,
  interrupted: 'transient',
  unavailable: 'transient',
  forbidden: 'user',
  limit_reached: 'user',
  not_shared: 'user',
  invalid_response: 'transient',
} as const satisfies Record<string, FailureFamily>
export const ChatReason = reasonEnum(chatFailureFamily)
export type ChatReason = z.infer<typeof ChatReason>

const label = z.string().trim().min(1).max(200)
const area = z.string().trim().min(1).max(80)
const time = z.int().positive()
export const ChatFields = z.record(z.string(), z.json())
export const NewChat = z.strictObject({
  title: label,
  area,
  tier: ChatTier,
  limitCents: z.int().min(1).max(chatLimits.conversationCents).default(chatLimits.conversationCents),
  retentionDays: ChatRetention.default(chatLimits.retentionDays),
})
export const Chat = NewChat.extend({
  id: ChatId,
  organizationId: OrganizationId,
  workspaceId: WorkspaceId,
  lastAt: time,
  expiresAt: time,
})
export type Chat = z.infer<typeof Chat>
export const ChatView = z.strictObject({
  area,
  address: z
    .string()
    .max(2048)
    .regex(/^\/(?!\/)[^#\\]*$/),
  period: z.strictObject({ from: z.iso.date(), to: z.iso.date() }).optional(),
  filters: z.record(label, z.union([label, z.array(label), z.boolean()])).optional(),
})
export const NewChatTurn = z.strictObject({
  question: z.string().trim().min(1).max(16000),
  view: ChatView.nullable(),
  model: label,
  priceReceipt: z.uuid().nullable(),
  instructionVersion: z.int().positive(),
})
export const ChatTurn = NewChatTurn.extend({
  way: AiWay.optional(),
  id: ChatTurnId,
  chatId: ChatId,
  number: z.int().positive(),
  state: ChatState,
  reason: ChatReason.nullable(),
  generation: z.int().positive(),
  createdAt: time,
  deadline: time,
  finishedAt: time.nullable(),
  feedback: z.enum(['up', 'down']).nullable(),
  feedbackReason: label.nullable(),
}).refine(
  (t) =>
    (t.state === 'failed') === (t.reason !== null) &&
    (t.state === 'running' || t.state === 'queued') === (t.finishedAt === null),
)
export type ChatTurn = z.infer<typeof ChatTurn>

export const StudyCard = z
  .strictObject({
    id: z.uuid(),
    idea: z
      .string()
      .regex(/^[a-z]+:[a-z0-9-]{1,80}$/)
      .optional(),
    intent: z.enum([
      'comparison',
      'pages',
      'evidence',
      'repeat',
      'cancel',
      'notices',
      'export',
      'data',
      'wording',
      'target',
      'task',
    ]),
  })
  .refine((card) => !['task', 'target'].includes(card.intent) || !!card.idea)
export type StudyCard = z.infer<typeof StudyCard>

const payload = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('text'), text: z.string().min(1) }),
  z.strictObject({
    kind: z.literal('call'),
    capability: label,
    input: ChatFields,
    durationMs: z.int().nonnegative(),
    outcome: z.union([z.literal('ok'), ChatReason]),
  }),
  z.strictObject({ kind: z.literal('display'), display: label, input: ChatFields }),
  z.strictObject({ kind: z.literal('offer'), product: label, selection: ChatFields }),
  z.strictObject({ kind: z.literal('task'), title: label, description: z.string().min(1) }),
])
export const ChatPayload = payload.refine(
  (value) =>
    (value.kind !== 'display' ||
      value.display !== 'study' ||
      StudyCard.safeParse(value.input).success) &&
    new TextEncoder().encode(JSON.stringify(value)).length <= chatLimits.partBytes,
)
export type ChatPayload = z.infer<typeof ChatPayload>
export const ChatPart = z.strictObject({
  turnId: ChatTurnId,
  number: z.int().positive(),
  payload: ChatPayload,
})
export type ChatPart = z.infer<typeof ChatPart>
// The figures of a shown query as the person may read them now. They are never stored here.
export const ChatFigures = Frame.extend({ data: z.record(z.string(), z.unknown()) })
// The cursor names the last part already received. Text lengths count UTF-16 code units.
export const ChatCursor = z.strictObject({
  turn: z.int().positive(),
  part: z.int().nonnegative(),
  textLength: z.int().min(0).max(chatLimits.partBytes),
})
export const ChatHistory = z.strictObject({
  chat: Chat,
  turns: z.array(ChatTurn),
  parts: z.array(ChatPart),
})
export type ChatCursor = z.infer<typeof ChatCursor>
export type ChatHistory = z.infer<typeof ChatHistory>

export const ChatList = z.strictObject({ chats: z.array(Chat) })
export const ChatRefused = z.strictObject({ ok: z.literal(false), reason: ChatReason })
export const ChatCreated = z.union([ChatRefused, z.strictObject({ ok: z.literal(true), chat: Chat })])
export const ChatChanged = z.union([ChatRefused, z.strictObject({ ok: z.literal(true) })])
const localProof = z.strictObject({ priceReceipt: z.null(), stamp: z.hex().length(64) })
const paidOffer = z.strictObject({
  way: AiWay.optional(),
  ok: z.literal(true),
  price: AgentModelPrice,
  eurPerUsd: z.string(),
  quantity: z.literal(1),
  maximumRounds: z.literal(chatLimits.rounds),
  feeCents: z.literal(0),
  reuseCents: z.literal(0),
  availableCents: z.int().nonnegative(),
  maximumCents: Chat.shape.limitCents,
  number: ChatTurn.shape.number,
  expiresAt: time,
  priceReceipt: z.uuid(),
})
export const ChatOffer = z.union([
  ChatRefused,
  localProof
    .extend({
      ok: z.literal(true),
      payer: z.null(),
      google: GoogleInvoice.optional(),
      way: AiWay.optional(),
      model: ModelName,
      maximumCents: z.literal(0),
      number: ChatTurn.shape.number,
      expiresAt: time,
    })
    .refine(({ way, model, google }) => (way === 'gemini_key' ? google?.model === model : !google))
    .refine(({ way, model }) =>
      model === 'local' ? way === undefined || way === 'local' : personal(way),
    ),
  paidOffer.extend({ payer: z.literal('direct'), currency: z.literal('USD') }),
  paidOffer.extend({
    payer: z.literal('wallet'),
    currency: z.literal('EUR'),
    markupPercent: z.literal(50),
    approvalRequired: z.boolean(),
  }),
])
const question = NewChatTurn.pick({ question: true, view: true }).extend({
  way: AiWay.optional(),
  ...ChatQuote.shape,
  number: ChatTurn.shape.number,
})
export const ChatQuestion = z.union([
  question.extend(localProof.shape),
  question.extend({ priceReceipt: z.uuid() }),
  question.extend({
    priceReceipt: z.uuid(),
    wallet: z.strictObject({ approved: z.literal(true), maximumCents: Chat.shape.limitCents }),
  }),
])
export const ChatAccepted = z.union([
  ChatRefused,
  z.strictObject({ ok: z.literal(true), turn: ChatTurn }),
])
export const ChatStop = z.strictObject({ generation: ChatTurn.shape.generation })
export const ChatVote = z
  .strictObject({ feedback: ChatTurn.shape.feedback, feedbackReason: ChatTurn.shape.feedbackReason })
  .refine((value) => value.feedback !== null || value.feedbackReason === null)
export const ChatUpdate = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('change'), history: ChatHistory, cursor: ChatCursor }),
  z.strictObject({ type: z.literal('heartbeat') }),
  z.strictObject({ type: z.literal('revoked'), reason: ChatReason }),
])
export type ChatUpdate = z.infer<typeof ChatUpdate>

export function chatCursor(history: ChatHistory, before: ChatCursor): ChatCursor {
  const turn = history.turns.at(-1)
  if (!turn) return before
  const part = history.parts.at(-1)
  if (part?.turnId !== turn.id)
    return turn.number === before.turn ? before : { turn: turn.number, part: 0, textLength: 0 }
  const continued = turn.number === before.turn && part.number === before.part
  return {
    turn: turn.number,
    part: part.number,
    textLength:
      part.payload.kind === 'text' ? part.payload.text.length + (continued ? before.textLength : 0) : 0,
  }
}
