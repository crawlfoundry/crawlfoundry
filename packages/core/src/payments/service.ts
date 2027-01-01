import { createHash } from 'node:crypto'
import { OrganizationId } from '@crawlfoundry/contracts/access'
import { CheckoutId } from '@crawlfoundry/contracts/checkout'
import {
  BankTransfer,
  CheckPaymentAccount,
  PaymentCommand,
  PaymentStatus,
  RefundRequest,
  SavePaymentAccount,
  StartPayment,
  TransferQuote,
  type PaymentAccount,
  type PaymentAccountResult,
  type PaymentBoard,
  type PaymentDocument,
  type PaymentFailure,
  type StartedPayment,
} from '@crawlfoundry/contracts/payments'
import {
  addresses,
  connectLinks,
  customerInvoices,
  payments,
  type Database,
  type Principal,
  type Tx,
} from '@crawlfoundry/database'
import { appPaths, appUrl, paymentReturnPath } from '../addresses.ts'
import { sellsConnect } from '../connect-cloud.ts'
import { Fault, ProviderError } from '../fault.ts'
import { logEvent, logged } from '../log.ts'
import { ProviderResponse } from '../providers/provider-http.ts'
import { events, hookUrl, paymentSetups } from './setup.ts'
import { openAccount, openSecret, sealSecret, type PaymentProviders } from './account.ts'
import { outcome, type Headers, type PaymentProvider } from './provider.ts'

export const hookPath = '/api/payments/'
type Options = { origin: string; key: Buffer; providers: PaymentProviders }
export type PaymentService = ReturnType<typeof paymentService>

// Only a public HTTPS address can receive messages of a provider.
function hookPrefix(origin: string) {
  const url = new URL(origin)
  const local =
    !url.hostname.includes('.') ||
    /^(?:\[.*\]|[\d.]+)$|\.(?:localhost|local|internal|test|invalid|lan|home|arpa|corp|intranet|onion)\.?$/.test(
      url.hostname,
    )
  return url.origin === origin && url.protocol === 'https:' && !local ? appUrl(origin, hookPath) : null
}

// Without a product nothing works yet, so a verified key can stay while the operator selects one.
function canSave(reason: PaymentFailure | null, current?: { product: string | null }) {
  if (!reason) return true
  if (current?.product) return false
  return (
    ['product_required', 'no_products'].includes(reason) || (!current && reason.startsWith('product_'))
  )
}

function exposesSecret(input: SavePaymentAccount, secret: string, products: { name: string }[]) {
  const { hookSecret, approval } = input
  return (
    approval?.includes(secret) ||
    (hookSecret && (approval?.includes(hookSecret) || products.some((p) => p.name.includes(hookSecret))))
  )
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
    return { account: openAccount(key, row), provider: provider(row.provider), version: row.version }
  }
  // The free check cannot try a right to write, so the first order may be the one to show it.
  async function refused(id: string, version: number, error: unknown) {
    if (!(error instanceof ProviderResponse) || ![401, 403].includes(error.status)) return
    const reason = error.status === 401 ? 'invalid_key' : 'checkout_refused'
    logEvent('warn', 'payments.refused', { code: reason })
    await payments.noteRefusal(db, id, version, reason).catch(logged('payments.refusal_failed'))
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
  async function destination(tx: Tx, team: OrganizationId, path: string | null, link: string | null) {
    if (link && (!sellsConnect(db) || !(await connectLinks.cloudLinks.origin(tx, team, link))))
      return { returnPath: null, connectId: null }
    return { returnPath: await paymentReturnPath(tx, team, path, !!link), connectId: link }
  }
  async function start(
    actor: Principal,
    team: OrganizationId,
    raw: StartPayment,
  ): Promise<StartedPayment> {
    const input = StartPayment.parse(raw)
    const made = await db.write(buyer(actor), async (tx) => {
      const page = await destination(tx, team, input.returnPath ?? null, input.connectId ?? null)
      const order = await payments.begin(tx, team, { ...input, ...page })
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
    const back = (left?: typeof target.account.mode) =>
      appUrl(origin, appPaths.payment(made.slug!, made.id, left))
    const { profile, email } = made.buyer
    const opened = await reached(
      target.provider
        .open(target.account, {
          checkoutId: made.id,
          business: input.business,
          netCents: input.netCents,
          tax: made.taxCents === null ? null : { cents: made.taxCents, version: made.taxVersion },
          locale: input.locale,
          successUrl: back(),
          cancelUrl: back(target.account.mode),
          buyer: {
            email,
            ...(input.business &&
              profile && {
                name: profile.name,
                street: profile.street,
                postal: profile.postal,
                city: profile.city,
                country: profile.country,
                ...(profile.vat_id && { vatId: profile.vat_id }),
              }),
          },
        })
        .catch(async (error: unknown) => {
          await refused(input.accountId, target.version, error)
          throw error
        }),
    )
    // Without this link the payment could not be found again, so nobody gets the
    // address of a page we did not store.
    const bound = await db.write(actor, (tx) =>
      payments.bind(tx, team, made.id, opened.reference, target.version),
    )
    if (!bound) throw new Fault('conflict')
    return { ok: true, id: made.id, url: opened.url }
  }
  async function status(
    actor: Principal,
    team: OrganizationId,
    raw: string,
    check: boolean,
    claimCelebration = false,
  ) {
    const id = CheckoutId.parse(raw)
    const read = async (tx: Tx) => {
      if (check) await payments.check(tx, team, id)
      const found = await payments.status(tx, team, id)
      if (!found) throw new Fault('not_found')
      const page = await destination(tx, team, found.returnPath, found.connectId)
      const celebrate =
        claimCelebration && found.state === 'paid' && (await payments.claimCelebration(tx, team, id))
      return PaymentStatus.parse({ ...found, ...page, celebrate })
    }
    return check || claimCelebration ? db.write(buyer(actor), read) : db.read(buyer(actor), read)
  }
  async function document(
    actor: Principal,
    team: OrganizationId,
    raw: string,
  ): Promise<PaymentDocument> {
    const id = CheckoutId.parse(raw)
    const found = await db.write(buyer(actor), (tx) => payments.documentSource(tx, team, id))
    if (!found) throw new Fault('not_found')
    if (!found.paymentId || !found.accountId) return { state: 'none' }
    const target = await account(found.accountId)
    return reached(target.provider.document(target.account, found.paymentId))
  }

  // ---------- Operator ----------
  const board = async (tx: Tx): Promise<PaymentBoard> => ({
    ...(await payments.board(tx, origin)),
    hookPrefix: hookPrefix(origin),
  })
  async function provision(actor: Principal, current: PaymentAccount): Promise<PaymentAccountResult> {
    const { id, provider: kind, mode, seller, reference } = current
    const target = await account(id)
    if (target.version !== current.version)
      return { result: 'conflict', board: await db.read(actor, board) }
    const api = target.provider
    const inspected = await api.inspect(target.account)
    return db.write(actor, async (tx) => {
      const locked = await payments.lockProvision(tx, current)
      // Concurrent saves wait at most 20 seconds for this lock.
      const source = { ...target.account, signal: AbortSignal.timeout(15_000) }
      const now = await board(tx)
      const saved = now.accounts.find((a) => a.id === id)
      if (!locked || saved?.version !== current.version || !saved.current || saved.retiredAt)
        return { result: 'conflict', board: now }
      let reason = inspected.reason
      let product = current.product
      let hookSealed: string | null = null
      if (inspected.reference === reference) {
        if (
          kind === 'polar' &&
          api.ensureProduct &&
          reason &&
          ['product_required', 'no_products', 'product_archived', 'product_not_found'].includes(reason)
        ) {
          const locale = await payments.operatorLocale(tx)
          const item = await api.ensureProduct(
            source,
            locale === 'de' ? 'Guthaben' : 'Credit',
            inspected.defaultCurrency,
          )
          reason = item.reason
          if (item.value) product = item.value
        }
        if (!reason && now.hookPrefix && !saved.hookSet) {
          const url = hookUrl(now.hookPrefix, saved)
          const hook = await api.ensureHook(source, url, events[kind])
          reason = hook.reason
          if (hook.value) hookSealed = sealSecret(key, current, 'hook', hook.value)
        }
      } else reason ??= 'wrong_organization'

      let version = current.version
      if (product !== current.product || hookSealed) {
        const result = await payments.saveAccount(tx, {
          id,
          version,
          provider: kind,
          mode,
          seller,
          reference,
          product,
          sealed: null,
          hint: null,
          hookSealed,
          resume: false,
        })
        if (result !== 'ok') return { result, board: await board(tx) }
        version++
      }
      const result = outcome(reason)
      if (!(await payments.recordTest(tx, id, version, result, reason, false))) {
        if (version !== current.version) throw new Fault('conflict')
        return { result: 'conflict', board: await board(tx) }
      }
      const check = { reason, products: [], checkedAt: Date.now() }
      return { result, check, board: await board(tx) }
    })
  }
  type SavedCommand = { action: 'enable' | 'provision'; id: string; version: number }
  async function configure(
    actor: Principal,
    raw: SavePaymentAccount | SavedCommand,
    action: 'save' | 'check' | 'enable' | 'provision',
  ): Promise<PaymentAccountResult> {
    const now = await db.read(session(actor), board)
    const current = now.accounts.find((a) => a.id === raw.id)
    const answer = (result: PaymentAccountResult['result']): PaymentAccountResult => ({
      result,
      board: now,
    })
    if ('action' in raw && !current) return answer('not_found')
    if ((current?.version ?? 0) !== raw.version || current?.retiredAt) return answer('conflict')
    const input: SavePaymentAccount =
      'action' in raw
        ? { id: raw.id, version: raw.version, provider: current!.provider, mode: current!.mode }
        : raw
    const { provider: kind, mode } = input
    if (current && (current.provider !== kind || current.mode !== mode)) return answer('conflict')
    if (kind === 'stripe' && input.product) return answer('invalid')
    if (!input.key && !current?.current) return answer('secret_required')
    if (action === 'provision') return provision(actor, current!)
    const secret = input.key ?? (await account(input.id)).account.secret
    const product = input.product ?? current?.product ?? null
    const seller = kind === 'polar' ? 'polar' : 'operator'
    const { reference, reason, products } = await provider(kind).inspect({
      id: input.id,
      provider: kind,
      mode,
      product,
      seller,
      secret,
      ...(current && { reference: current.reference }),
    })
    if (exposesSecret(input, secret, products)) return answer('invalid')
    const check = { reason, products, checkedAt: Date.now() }
    const tested = outcome(reason)
    const awaitingProduct =
      reason === 'product_required' || (action === 'save' && !product && reason === 'no_products')
    const result = awaitingProduct ? (action === 'enable' ? 'not_ready' : 'ok') : tested
    // A draft never supplies evidence for the saved key or product.
    const draft = !!input.key || product !== current?.product
    const activating = action === 'enable' && tested === 'ok'
    const store = action === 'save' && reference && canSave(reason, current)
    if (!store && draft) return { ...answer(result), check }

    // A new draft can identify the same merchant after Replace access.
    const retired = now.accounts.find(
      (a) => a.retiredAt && a.provider === kind && a.mode === mode && a.reference === reference,
    )
    const id = retired?.id ?? input.id
    return db.write(actor, async (tx) => {
      const done = async (result: PaymentAccountResult['result']): Promise<PaymentAccountResult> => ({
        result,
        check,
        board: await board(tx),
      })
      let version = retired?.version ?? input.version
      if (store && reference) {
        const bound = { provider: kind, mode, reference }
        const saved = await payments.saveAccount(tx, {
          ...bound,
          id,
          version,
          resume: !!retired,
          seller,
          // A refused product never becomes the selected one.
          product: reason ? null : product,
          sealed: input.key ? sealSecret(key, bound, 'key', input.key) : null,
          hint: input.key ? input.key.slice(-4) : null,
          hookSealed: input.hookSecret ? sealSecret(key, bound, 'hook', input.hookSecret) : null,
        })
        if (saved !== 'ok') return done(saved)
        version++
        if (input.approval) {
          const approved = await payments.changeAccount(tx, id, version, 'approve', input.approval)
          if (approved !== 'ok') throw new Fault('conflict')
          version++
        }
      }
      if (!(await payments.recordTest(tx, id, version, tested, reason, activating))) {
        if (store) throw new Fault('conflict')
        return done('conflict')
      }
      if (activating) return done(await payments.changeAccount(tx, id, version, 'enable'))
      return done(result)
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
    return (
      (await reached(
        target.provider.refunded(target.account, ordered.paymentId, ordered.requestIds),
      )) !== null
    )
  }
  async function saveSeller(tx: Tx, input: Extract<PaymentCommand, { action: 'saveSeller' }>) {
    const result = await customerInvoices.saveSeller(tx, input.version, input.details)
    if (result === 'ok') await customerInvoices.pauseRetention(tx, input.retentionPaused)
    return result
  }
  async function command(actor: Principal, raw: PaymentCommand): Promise<PaymentAccountResult> {
    const input = PaymentCommand.parse(raw)
    if (input.action === 'enable' || input.action === 'provision')
      return configure(
        actor,
        { action: input.action, id: input.id, version: input.version },
        input.action,
      )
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
    const accepted = delivery === 'other' ? delivery : await payments.accept(db, address, delivery)
    // The receipt is stored. This evidence for the setup can neither hold it up nor lose it.
    await payments
      .confirmHook(db, address, hook.version, origin)
      .catch(logged('payments.evidence_failed'))
    return accepted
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
    setup: async (actor: Principal) => paymentSetups(await db.read(session(actor), board)),
    check: (actor: Principal, raw: CheckPaymentAccount) =>
      configure(actor, CheckPaymentAccount.parse(raw), 'check'),
    save: (actor: Principal, raw: SavePaymentAccount) =>
      configure(actor, SavePaymentAccount.parse(raw), 'save'),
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
