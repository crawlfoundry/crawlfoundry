import { z } from 'zod'
import { Id } from '@crawlfoundry/contracts/agent/common'
import {
  ApprovalText,
  ConfirmPurchase,
  endingNotes,
  Purchase,
  purchaseSample as sample,
  PurchasePreview,
  type PurchaseKind,
} from '@crawlfoundry/contracts/agent/purchases'
import { runService } from '../index.ts'
import { purchaseService, area, capability, tool, type Answer, type Call } from './registry.ts'

// The answer of every …_preview. input is what the source of this kind stores, so that a
// person can be asked with the price of later (packages/core/src/purchases).
export async function previewed(
  { actor, site, purchases }: Call,
  kind: PurchaseKind,
  input: unknown,
): Promise<Answer<PurchasePreview>> {
  return { data: await purchaseService(purchases).preview({ actor, site: site.id }, kind, input) }
}
export type Smaller = { input: () => unknown; count: number; depth?: number; grid?: string }
// Every count below the full one, the largest first.
export const fewer = (count: number) => Array.from({ length: count - 1 }, (_, i) => count - 1 - i)
// With maxCents. choices: the wish and smaller ones, the dearest first, each with what it covers.
export async function previewedWithin(
  { actor, site, purchases }: Call,
  kind: PurchaseKind,
  choices: Smaller[],
  maxCents: number,
): Promise<Answer<PurchasePreview>> {
  const inputs = choices.map(({ input }) => input)
  const { at, preview } = await purchaseService(purchases).previewWithin(
    { actor, site: site.id },
    kind,
    inputs,
    maxCents,
  )
  const shown = choices[at ?? choices.length - 1]
  const fitted = PurchasePreview.shape.fitted.parse({
    maxCents,
    count: at === null ? 0 : shown?.count,
    of: choices[0]?.count,
    ...(shown?.depth && { depth: shown.depth }),
    ...(shown?.grid && { grid: shown.grid }),
  })
  return { data: { ...preview, fitted } }
}
const target = ({ actor, site }: Call) => ({ actor, site: site.id })
// An accepted purchase goes on in its runs. A schedule starts them later, again and again.
async function followed({ db, reader, site }: Call, bought: Purchase): Promise<Answer<Purchase>> {
  const cents = bought.chargedCents ?? 0
  if (bought.state !== 'accepted' || bought.scheduleId) return { data: bought, cents }
  // Nothing links it to a schedule any more and none of its runs ever started.
  if (['automation.schedule', 'local.schedule'].includes(bought.kind) && !bought.runs.length) {
    const ended = { state: 'incomplete', reason: 'replaced', note: endingNotes.replaced } as const
    return { data: { ...bought, ...ended }, cents }
  }
  const { open, ended } = await runService(db).openOf(reader, site.id, bought.runs)
  // What never answered can still arrive while its money is held. The rest is there and is not
  // worth waiting for.
  const lost = ended.filter((run) => run.state === 'unresolved')
  const waiting = lost.find((run) => run.next.action === 'wait')
  if (open || !ended.length || (bought.chargedCents === null && !waiting))
    return { data: { ...bought, afterSeconds: open?.next.afterSeconds ?? 15 }, cents }
  const short = waiting ?? lost[0] ?? ended.find((run) => run.state !== 'completed')
  if (!short) return { data: { ...bought, state: 'delivered', afterSeconds: null }, cents }
  const reason = short.reason ?? short.state
  const afterSeconds = waiting?.next.afterSeconds ?? null
  const note =
    waiting || !lost.length
      ? undefined
      : endingNotes[bought.payer === 'supplier' ? 'maybe_billed' : 'not_charged']
  return { data: { ...bought, state: 'incomplete', reason, afterSeconds, note }, cents }
}

export async function confirmPreview(call: Call, previewId: string) {
  return followed(
    call,
    await purchaseService(call.purchases).confirm(target(call), previewId, call.within),
  )
}

const confirm = capability({
  id: 'purchases.confirm',
  right: 'buy',
  title: { de: 'Kauf bestätigen', en: 'Confirm a purchase' },
  text: {
    de: 'Kauft genau das, was eine Vorschau gezeigt hat, zum gezeigten Höchstbetrag. Im Budget der Verbindung wird sofort bestellt, sonst wird ein Mensch gefragt und die Antwort enthält den Link dazu. Dieselbe Vorschau noch einmal zu bestätigen kauft nichts Zweites und nennt den Stand: accepted heißt unterwegs, afterSeconds sagt, wann sich die nächste Frage lohnt. delivered heißt, alles ist gespeichert und lässt sich jetzt lesen. incomplete heißt, ein Teil kam nicht an, runs_get nennt den Grund. Mit afterSeconds kann er noch kommen, ohne endet das Warten. note sagt dann, was mit den Kosten ist und ob eine neue Vorschau hilft.',
    en: 'Buys exactly what a …_preview showed, for at most the amount it showed. Within the budget of this connection it orders at once. Otherwise a person is asked: state is waiting_approval and approval.url is the page to hand to them. Confirming the same preview again never buys twice and tells how far it is. accepted: still on its way, ask again after afterSeconds. delivered: everything is stored, read it now with the tools of its area. incomplete: a part did not arrive, runs_get with an ID from runs says why. With afterSeconds it may still come, without it do not wait. note then says what it costs and whether a new preview helps. This spends real money.',
  },
  input: ConfirmPurchase,
  output: Purchase,
  rest: { method: 'POST', path: '/purchases', status: 202 },
  idempotent: true,
  additive: true,
  example: { previewId: sample },
  run: (call, { previewId }) => confirmPreview(call, previewId),
})
const ask = capability({
  id: 'purchases.ask',
  right: 'buy',
  title: { de: 'Um Freigabe bitten', en: 'Ask for approval' },
  text: {
    de: 'Bittet einen Menschen, eine Vorschau freizugeben, mit einer Begründung in eigenen Worten. Offen für 24 Stunden. Nur der Mensch kauft.',
    en: 'Asks a person to approve a preview, with a reason in your own words. Open for 24 hours. Hand over approval.url. Only the person buys, this call spends nothing.',
  },
  input: z.strictObject({
    previewId: Id,
    reason: ApprovalText.describe('Why this purchase helps. The person reads it as your words.'),
  }),
  output: Purchase,
  rest: { method: 'POST', path: '/purchases/{previewId}/approval', status: 202 },
  idempotent: true,
  additive: true,
  example: { previewId: sample, reason: 'Die Kennzahlen fehlen für die Auswahl der nächsten Themen.' },
  run: async (call, { previewId, reason }) =>
    followed(
      call,
      await purchaseService(call.purchases).ask(target(call), previewId, call.within, reason),
    ),
})
const withdraw = capability({
  id: 'purchases.withdraw',
  right: 'buy',
  title: { de: 'Bitte um Freigabe zurückziehen', en: 'Withdraw a request for approval' },
  text: {
    de: 'Zieht eine offene Bitte um Freigabe zurück. Eine schon beantwortete bleibt, wie sie ist.',
    en: 'Takes an open request for approval back. One that was answered stays as it is.',
  },
  input: ConfirmPurchase,
  output: Purchase,
  rest: { method: 'DELETE', path: '/purchases/{previewId}/approval' },
  example: { previewId: sample },
  run: async (call, { previewId }) => ({
    data: await purchaseService(call.purchases).withdraw(target(call), previewId, call.within),
  }),
})

export const purchases = area(
  'purchases',
  { de: 'Einkäufe', en: 'Purchases' },
  {
    tools: [
      tool({ name: 'purchases_confirm', title: confirm.title, text: confirm.text, core: true }, confirm),
      tool(
        {
          name: 'approvals_request',
          title: ask.title,
          text: {
            de: 'Bittet einen Menschen um die Freigabe eines Kaufs oder zieht die Bitte zurück.',
            en: 'Asks a person to approve a purchase with your reason, or takes the request back. purchases_confirm already asks when the budget is too small, so use this to add a reason or to ask first.',
          },
        },
        { action: { ask, withdraw } },
      ),
    ],
  },
)
