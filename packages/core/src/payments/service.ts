import { createHash, randomUUID } from 'node:crypto'
import { OrganizationId } from '@crawlfoundry/contracts/access'
import { CheckoutId } from '@crawlfoundry/contracts/checkout'
import {
  BankTransfer,
  PaymentCommand,
  PaymentStatus,
  RefundRequest,
  SavePaymentAccount,
  StartPayment,
  TransferQuote,
  type PaymentAccountResult,
  type PaymentBoard,
  type PaymentDocument,
  type PaymentTestOutcome,
  type StartedPayment,
} from '@crawlfoundry/contracts/payments'
import {
  addresses,
  customerInvoices,
  payments,
  type Database,
  type Principal,
  type Tx,
} from '@crawlfoundry/database'
import { appPaths, appUrl } from '../addresses.ts'
import { Fault, ProviderError } from '../fault.ts'
import { ProviderResponse } from '../providers/provider-http.ts'
import { openAccount, openSecret, sealSecret, type PaymentProviders } from './account.ts'
import type { Headers, PaymentProvider } from './provider.ts'

export const hookPath = '/api/payments/'
type Options = { origin: string; key: Buffer; providers: PaymentProviders }
export type PaymentService = ReturnType<typeof paymentService>

// Only a public HTTPS address can receive messages of a provider.
function hookPrefix(origin: string) {
  const { protocol, hostname } = new URL(origin)
  const local = /^(?:localhost|\[.*\]|[\d.]+)$|\.(?:localhost|local|internal|test)$/.test(hostname)
  return protocol === 'https:' && !local ? origin + hookPath : null
}
function outcomeOf(error: unknown): Exclude<PaymentTestOutcome, 'ok'> {
  if (error instanceof ProviderResponse && [401, 403].includes(error.status)) return 'auth'
  if (!(error instanceof ProviderError)) throw error
  return error.issue === 'access' ? 'auth' : error.issue === 'invalid' ? 'invalid' : 'unavailable'
}

export function paymentService(db: Database, { origin, key, providers }: Options) {
  function session(actor: Principal) {
    if (actor.kind !== 'session') throw new Fault('forbidden')
    return actor
  }
  function buyer(actor: Principal) {
    if (!session(actor).expectedAccess) throw new Fault('forbidden')
    return actor
  }
  function provider(kind: keyof PaymentProviders): PaymentProvider {
    const found = providers[kind]
    if (!found) throw new Fault('unavailable')
    return found
  }
  // The person was authorized for this purchase before. Keys never leave this module.
  async function account(id: string) {
    const row = (await payments.runtime(db)).find((r) => r.id === id)
    if (!row) throw new Fault('unavailable')
    return { account: openAccount(key, row), provider: provider(row.provider) }
  }
  async function reached<T>(run: Promise<T>) {
    try {
      return await run
    } catch (error) {
      if (error instanceof ProviderError) throw new Fault('unavailable')
      throw error
    }
  }

  // ---------- Customer ----------
  async function start(
    actor: Principal,
    team: OrganizationId,
    raw: StartPayment,
  ): Promise<StartedPayment> {
    const input = StartPayment.parse(raw)
    const made = await db.write(buyer(actor), async (tx) => {
      const order = await payments.begin(tx, team, input)
      if ('error' in order) return order
      const { organizations } = await addresses.slugs(tx)
      return { ...order, slug: organizations[team], buyer: await payments.buyer(tx, team) }
    })
    if ('error' in made) return { ok: false, reason: made.error }
    if (!made.slug) throw new Fault('forbidden')
    const target = await account(input.accountId)
    if (made.session) {
      const url = await reached(target.provider.resume(target.account, made.session))
      return url ? { ok: true, id: made.id, url } : { ok: false, reason: 'conflict' }
    }
    const back = (value: string) =>
      appUrl(
        origin,
        appPaths.funds(made.slug!) + '?' + new URLSearchParams({ payment: value }).toString(),
      )
    const { profile, email } = made.buyer
    const opened = await reached(
      target.provider.open(target.account, {
        checkoutId: made.id,
        netCents: input.netCents,
        tax: made.taxCents === null ? null : { cents: made.taxCents, version: made.taxVersion },
        locale: input.locale,
        successUrl: back(made.id),
        cancelUrl: back('cancelled'),
        buyer: {
          email,
          ...(profile && {
            name: profile.name,
            street: profile.street,
            postal: profile.postal,
            city: profile.city,
            country: profile.country,
            ...(profile.vat_id && { vatId: profile.vat_id }),
          }),
        },
      }),
    )
    // Without this link the payment could not be found again, so nobody gets the
    // address of a page we did not store.
    if (!(await db.write(actor, (tx) => payments.bind(tx, team, made.id, opened.reference))))
      throw new Fault('conflict')
    return { ok: true, id: made.id, url: opened.url }
  }
  async function status(actor: Principal, team: OrganizationId, raw: string, check: boolean) {
    const id = CheckoutId.parse(raw)
    if (check) await db.write(buyer(actor), (tx) => payments.check(tx, team, id))
    const found = await db.read(buyer(actor), (tx) => payments.status(tx, team, id))
    if (!found) throw new Fault('not_found')
    return PaymentStatus.strip().parse(found)
  }
  async function document(
    actor: Principal,
    team: OrganizationId,
    raw: string,
  ): Promise<PaymentDocument> {
    const id = CheckoutId.parse(raw)
    const found = await db.read(buyer(actor), (tx) => payments.status(tx, team, id))
    if (!found) throw new Fault('not_found')
    if (!found.paymentId || !found.accountId) return { state: 'none' }
    const target = await account(found.accountId)
    return reached(target.provider.document(target.account, found.paymentId))
  }

  // ---------- Operator ----------
  const board = async (tx: Tx): Promise<PaymentBoard> => ({
    ...(await payments.board(tx)),
    hookPrefix: hookPrefix(origin),
  })
  async function save(actor: Principal, raw: SavePaymentAccount): Promise<PaymentAccountResult> {
    const input = SavePaymentAccount.parse(raw)
    const { provider: kind, mode } = input
    const api = provider(kind)
    const now = await db.read(session(actor), board)
    const current = now.accounts.find((a) => a.id === input.id)
    const answer = (result: PaymentAccountResult['result'], shown: PaymentBoard = now) => ({
      result,
      board: shown,
    })
    if ((current?.version ?? 0) !== input.version) return answer('conflict')
    if (current && (current.provider !== kind || current.mode !== mode)) return answer('conflict')
    const seller = kind === 'polar' ? ('polar' as const) : ('operator' as const)
    const product = input.product ?? current?.product ?? null
    let reference = current?.reference
    if (input.key) {
      try {
        reference = await api.identify({
          id: input.id,
          provider: kind,
          mode,
          product,
          seller,
          secret: input.key,
        })
      } catch (error) {
        return answer(outcomeOf(error))
      }
    }
    if (!reference) return answer('secret_required')
    // Another account at the provider is a new account here. The previous one
    // stays readable for its own purchases.
    const same = current?.reference === reference
    const id = same || !current ? input.id : randomUUID()
    const bound = { provider: kind, mode, reference }
    const stored = await db.write(actor, async (tx) => {
      const result = await payments.saveAccount(tx, {
        ...bound,
        id,
        version: same ? input.version : 0,
        seller,
        product,
        sealed: input.key ? sealSecret(key, bound, 'key', input.key) : null,
        hint: input.key ? input.key.slice(-4) : null,
        hookSealed: input.hookSecret ? sealSecret(key, bound, 'hook', input.hookSecret) : null,
      })
      let version = same ? input.version + 1 : 1
      if (result === 'ok' && input.approval) {
        await payments.changeAccount(tx, id, version, 'approve', input.approval)
        version++
      }
      return { result, version, board: await board(tx) }
    })
    if (stored.result !== 'ok') return answer(stored.result, stored.board)
    const target = await account(id)
    const outcome = await api.probe(target.account)
    return db.write(actor, async (tx) => {
      await payments.recordTest(tx, id, stored.version, outcome)
      const result =
        outcome === 'ok' && input.enable
          ? await payments.changeAccount(tx, id, stored.version, 'enable')
          : outcome
      return { result, board: await board(tx) }
    })
  }
  // The same reference in another spelling is the same transfer.
  const digest = (reference: string) =>
    createHash('sha256').update(reference.replace(/\s+/g, ' ').toUpperCase()).digest('hex')
  // Money may only leave by hand if the provider shows no refund right now.
  async function alreadyRefunded(actor: Principal, id: string) {
    const ordered = await db.read(session(actor), (tx) => payments.orderedRefunds(tx, id))
    if (!ordered) return false
    const target = await account(ordered.accountId)
    return reached(target.provider.refunded(target.account, ordered.paymentId, ordered.requestIds))
  }
  async function saveSeller(tx: Tx, input: Extract<PaymentCommand, { action: 'saveSeller' }>) {
    const result = await customerInvoices.saveSeller(tx, input.version, input.details)
    if (result === 'ok') await customerInvoices.pauseRetention(tx, input.retentionPaused)
    return result
  }
  async function command(actor: Principal, raw: PaymentCommand): Promise<PaymentAccountResult> {
    const input = PaymentCommand.parse(raw)
    if (input.action === 'refundByTransfer' && (await alreadyRefunded(actor, input.id)))
      return db.write(session(actor), async (tx) => {
        await payments.recheck(tx, input.id)
        return { result: 'refund_found', board: await board(tx) }
      })
    return db.write(session(actor), async (tx) => {
      const result =
        input.action === 'saveSeller'
          ? await saveSeller(tx, input)
          : input.action === 'approveSales'
            ? await payments.approveSales(tx, input.note).then(() => 'ok' as const)
            : input.action === 'decideRefund'
              ? await payments.decideRefund(tx, input)
              : input.action === 'refundByTransfer'
                ? await payments.refundByTransfer(tx, { ...input, hash: digest(input.reference) })
                : await payments.changeAccount(tx, input.id, input.version, input.action)
      return { result, board: await board(tx) }
    })
  }
  async function transfer(actor: Principal, raw: BankTransfer) {
    const { organizationId, reference, ...input } = BankTransfer.parse(raw)
    const hash = digest(reference)
    return db.write(session(actor), async (tx) => {
      const booked = await payments.bookTransfer(tx, organizationId, { ...input, hash })
      return { result: 'error' in booked ? booked.error : ('ok' as const), board: await board(tx) }
    })
  }

  // ---------- Messages of a provider ----------
  // The receipt is stored before the answer. Nothing is booked here.
  async function receive(address: string, headers: Headers, body: string) {
    const hook = await payments.hook(db, address)
    if (!hook) throw new Fault('not_found')
    const api = provider(hook.provider)
    const delivery = api.verify(openSecret(key, hook, 'hook', hook.secret), headers, body, Date.now())
    if (delivery === 'refused') throw new Fault('forbidden')
    return delivery === 'other' ? 'other' : payments.accept(db, address, delivery)
  }
  return {
    view: (actor: Principal, team: OrganizationId, page: number) =>
      db.read(buyer(actor), (tx) => payments.view(tx, team, page)),
    start,
    status,
    document,
    refund: async (actor: Principal, team: OrganizationId, raw: string, request: RefundRequest) => {
      const id = CheckoutId.parse(raw)
      const input = RefundRequest.parse(request)
      return {
        result: await db.write(buyer(actor), (tx) => payments.requestRefund(tx, team, id, input)),
      }
    },
    board: (actor: Principal) => db.read(session(actor), board),
    save,
    command,
    transferQuote: (actor: Principal, raw: unknown) => {
      const { organizationId, netCents } = TransferQuote.parse(raw)
      return db.read(session(actor), (tx) =>
        payments.transferQuote(tx, OrganizationId.parse(organizationId), netCents),
      )
    },
    transfer,
    receive,
  }
}
