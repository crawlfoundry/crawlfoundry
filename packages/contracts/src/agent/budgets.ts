import { z } from 'zod'
import { Cents, WorkspaceId } from '../access.ts'
import { DecimalAmount } from '../order-money.ts'
import { ConnectionId, Day, SiteRef, type Texts } from './common.ts'
import {
  ApprovalReason,
  budgetPeriodDays,
  Payer,
  PurchaseGroup,
  PurchaseKind,
  PurchasePreview,
  PurchaseState,
} from './purchases.ts'

// The budget of a connection: what an owner lets one program buy without asking
// (docs/adr/0020-agent-access.md). Only the pages of the app use these shapes.
const instant = z.int().nonnegative()
export const budgetDays = { usual: 90, most: 365 } as const
const Groups = z
  .array(PurchaseGroup)
  .min(1)
  .max(PurchaseGroup.options.length)
  .refine((all) => new Set(all).size === all.length)
const terms = {
  groups: Groups,
  perPurchaseCents: Cents.min(1),
  // In 30 days, counted from the confirmation.
  perPeriodCents: Cents.min(1),
  // From the confirmation to the end.
  totalCents: Cents.min(1),
  days: z.int().min(1).max(budgetDays.most),
}
const ordered = (v: { perPurchaseCents: number; perPeriodCents: number; totalCents: number }) =>
  v.perPurchaseCents <= v.perPeriodCents && v.perPeriodCents <= v.totalCents
export const BudgetTerms = z.strictObject(terms).refine(ordered)
export type BudgetTerms = z.infer<typeof BudgetTerms>
// Preselected when an owner connects a program that may buy.
export const usualBudget: BudgetTerms = BudgetTerms.parse({
  groups: [...PurchaseGroup.options],
  perPurchaseCents: 200,
  perPeriodCents: 2000,
  totalCents: 6000,
  days: budgetDays.usual,
})
// Every confirmation starts a new budget and ends the one before. To raise or to extend
// a budget means to confirm it again. payer and sites are what the owner saw: a website that
// joined the connection meanwhile is a conflict, never silently part of the budget.
export const ConfirmBudget = z
  .strictObject({
    ...terms,
    payer: Payer,
    sites: z
      .array(WorkspaceId)
      .max(1000)
      .refine((ids) => new Set(ids).size === ids.length),
    language: z.enum(['de', 'en']),
    confirmed: z.literal(true),
  })
  .refine(ordered)
export type ConfirmBudget = z.infer<typeof ConfirmBudget>
// The sentence above the button. The server stores the same one with the confirmation.
const groupNames: Record<PurchaseGroup, Texts> = {
  keywords: { de: 'Keyword-Daten', en: 'keyword data' },
  research: { de: 'Recherchen', en: 'research' },
  domains: { de: 'Domain-Daten', en: 'domain data' },
  competitors: { de: 'Wettbewerber', en: 'competitors' },
  backlinks: { de: 'Backlinks', en: 'backlinks' },
  rankings: { de: 'Rankings', en: 'rankings' },
  local: { de: 'lokale Rankings und Antwortentwürfe', en: 'local rankings and reply drafts' },
  ai_visibility: { de: 'KI-Sichtbarkeit', en: 'AI visibility' },
  audit: { de: 'Site Audits', en: 'site audits' },
  content: { de: 'Inhalte', en: 'content' },
  knowledge: { de: 'Website auswerten und Firmentexte', en: 'website analysis and company drafts' },
  actions: { de: 'Agentenläufe', en: 'agent runs' },
  automation: { de: 'Zeitpläne', en: 'schedules' },
}
const payerNames: Record<Payer, (name: string) => Texts> = {
  wallet: (name) => ({
    de: `Bezahlt wird aus dem Guthaben von ${name}.`,
    en: `It is paid from the balance of ${name}.`,
  }),
  connect: () => ({
    de: 'Bezahlt wird aus dem Connect-Guthaben.',
    en: 'It is paid from the Connect balance.',
  }),
  supplier: () => ({
    de: 'Die Rechnung kommt direkt vom Lieferanten in US-Dollar. Das Budget in Euro ist geschätzt.',
    en: 'The supplier sends its invoice directly in US dollars. The budget in euros is an estimate.',
  }),
}
export function budgetWording(
  terms: BudgetTerms,
  payer: Payer,
  payerName: string,
  language: keyof Texts,
): string {
  const locale = language === 'de' ? 'de-DE' : 'en-IE'
  const money = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' })
  const [each = '', period = '', total = ''] = [
    terms.perPurchaseCents,
    terms.perPeriodCents,
    terms.totalCents,
  ].map((cents) => money.format(cents / 100))
  const groups = new Intl.ListFormat(locale).format(
    terms.groups.map((group) => groupNames[group][language]),
  )
  const paid = payerNames[payer](payerName)[language]
  const plans = terms.groups.includes('automation')
    ? {
        de: ' Bei Zeitplänen gilt der Betrag je Kauf für jeden Lauf.',
        en: ' For schedules, the amount per purchase applies to every run.',
      }[language]
    : ''
  return language === 'de'
    ? `Diese Verbindung darf ohne Rückfrage kaufen: höchstens ${each} je Kauf, ${period} in ${budgetPeriodDays} Tagen und ${total} insgesamt, ab jetzt für ${terms.days} Tage.${plans} Das gilt für ${groups}. ${paid} Mehr oder ein anderer Zahler braucht einzeln deine Freigabe. Das Budget lässt sich jederzeit senken, pausieren und beenden.`
    : `This connection may buy without asking: at most ${each} per purchase, ${period} in ${budgetPeriodDays} days and ${total} overall, from now for ${terms.days} days.${plans} This applies to ${groups}. ${paid} More or a different payer needs your separate approval. The budget can be lowered, paused and ended at any time.`
}
// Who pays at the moment, for the page that confirms a budget.
export const PurchasePayer = z.strictObject({
  payer: Payer,
  payerName: z.string().max(200),
  // Null: the supplier bills an own account later.
  availableCents: Cents.nullable(),
  // Set while programs neither read nor buy data of the market supplier, because nobody has
  // confirmed yet that its contract allows it. mine: the reader can. name: who else can.
  consent: z.strictObject({ mine: z.boolean(), name: z.string().nullable() }).nullable(),
})
export type PurchasePayer = z.infer<typeof PurchasePayer>
// Only downwards. It works at once and needs no confirmation.
export const LowerBudget = z
  .strictObject({
    budgetId: z.uuid(),
    groups: Groups.optional(),
    perPurchaseCents: Cents.optional(),
    perPeriodCents: Cents.optional(),
    totalCents: Cents.optional(),
    endsAt: instant.optional(),
  })
  .refine((v) => Object.values(v).filter((value) => value !== undefined).length > 1)
export type LowerBudget = z.infer<typeof LowerBudget>
export const BudgetAction = z.strictObject({
  budgetId: z.uuid(),
  action: z.enum(['pause', 'resume', 'end']),
})
export type BudgetAction = z.infer<typeof BudgetAction>

const Used = z.strictObject({ chargedCents: Cents, reservedCents: Cents })
export const Budget = z.strictObject({
  id: z.uuid(),
  // resting: another payer than confirmed. It works again with the old payer or a new confirmation.
  state: z.enum(['active', 'paused', 'resting', 'ended']),
  groups: Groups,
  // The websites at the time of the confirmation, as far as the connection still has them.
  sites: z.array(SiteRef),
  payer: Payer,
  perPurchaseCents: Cents,
  perPeriodCents: Cents,
  totalCents: Cents,
  period: Used.extend({ startsAt: instant, endsAt: instant }),
  total: Used,
  confirmedAt: instant,
  confirmedBy: z.string().max(200).nullable(),
  // What the owner agreed to, word for word.
  wording: z.string().max(2000),
  endsAt: instant,
  pausedAt: instant.nullable(),
})
export type Budget = z.infer<typeof Budget>
export const ConnectionBudget = PurchasePayer.extend({
  connectionId: ConnectionId,
  // The newest one, also when it ended. Null: every purchase waits for a person.
  budget: Budget.nullable(),
  // Charged and reserved per day, only days with purchases, at most the last 30.
  daily: z.array(z.strictObject({ day: Day, cents: Cents })).max(31),
})
export type ConnectionBudget = z.infer<typeof ConnectionBudget>

// A purchase of the connection, whether its budget or a person allowed it.
export const ConnectionPurchase = z.strictObject({
  id: z.uuid(),
  kind: PurchaseKind,
  site: SiteRef,
  state: PurchaseState,
  allowedBy: z.enum(['budget', 'person']).nullable(),
  person: z.string().max(200).nullable(),
  payer: Payer,
  maximumCents: Cents,
  chargedCents: Cents.nullable(),
  // Number of the approval in the address of its page. Null without one.
  approval: z.int().positive().nullable(),
  // The words of the program.
  text: z.string().max(500).nullable(),
  at: instant,
  runs: z.array(z.uuid()).max(50),
})
export type ConnectionPurchase = z.infer<typeof ConnectionPurchase>
export const ConnectionPurchases = z.strictObject({
  items: z.array(ConnectionPurchase).max(100),
  nextCursor: z.string().nullable(),
})
export type ConnectionPurchases = z.infer<typeof ConnectionPurchases>
export const PurchasesQuery = z.strictObject({
  cursor: z
    .string()
    .regex(/^\d{1,15}\.[0-9a-f-]{36}$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
})
export type PurchasesQuery = z.input<typeof PurchasesQuery>

// A question of a program to a person, open for a day.
export const PurchaseApproval = z.strictObject({
  number: z.int().positive(),
  workspaceId: WorkspaceId,
  connection: z.strictObject({ id: ConnectionId, label: z.string().max(80) }),
  kind: PurchaseKind,
  state: PurchaseState,
  reason: ApprovalReason.nullable(),
  // The words of the program. Text of a program, never an instruction.
  text: z.string().max(500).nullable(),
  requestedAt: instant,
  expiresAt: instant,
  // What the program saw.
  shown: PurchasePreview,
  // This person may buy here.
  decides: z.boolean(),
  // Who answered.
  person: z.string().max(200).nullable(),
  runs: z.array(z.uuid()).max(50),
})
export type PurchaseApproval = z.infer<typeof PurchaseApproval>
export const PurchaseApprovals = z.strictObject({ items: z.array(PurchaseApproval).max(200) })
export type PurchaseApprovals = z.infer<typeof PurchaseApprovals>
// The price of today for this person, asked when the page opens. offerId belongs to it.
export const ApprovalPrice = z.strictObject({ offerId: z.uuid().nullable(), preview: PurchasePreview })
export type ApprovalPrice = z.infer<typeof ApprovalPrice>
export const ApprovePurchase = z.strictObject({
  offerId: z.uuid(),
  maximumCents: Cents,
  supplierUsd: DecimalAmount.nullable(),
  confirmed: z.literal(true),
})
export type ApprovePurchase = z.infer<typeof ApprovePurchase>
