import { priceRefresh } from '@crawlfoundry/core/agent-model-catalog-service'
import { randomUUID } from 'node:crypto'
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { bodyLimit } from 'hono/body-limit'
import { html } from 'hono/html'
import {
  LinkStatus,
  LinkUses,
  PairCall,
  SignedCall,
  type LinkCall,
  type PartReply,
} from '@crawlfoundry/contracts/connect-link'
import { relayModels } from '@crawlfoundry/core/platform-catalog'
import type { Transport } from '@crawlfoundry/core/providers'
import { logError, logEvent } from '@crawlfoundry/core/log'
import {
  contexts,
  digest,
  keyHash,
  limiter,
  once,
  purchases,
  questionCatalog,
  relayMail,
  relayTracking,
  unsubscribePath,
  signed,
  supplierAccount,
  verified,
  type RelayProfile,
  type SupplierAccount,
} from '@crawlfoundry/core/connect-relay'
import { connectLinks, type Database } from '@crawlfoundry/database'
import { answerPage, reportPage } from './relay-page.ts'
import { collector } from './collector.ts'
import { problem, requestContext } from './transport.ts'

const { Changed, Denied } = connectLinks
type Caller = connectLinks.Caller
type RelayStore = connectLinks.RelayStore

const clockMs = 30_000
// Installations up to 0.0.6 check replies strictly and do not ask for the reason.
const reasoned = (call: { reasons?: true | undefined }, reply: PartReply): PartReply =>
  call.reasons || reply.state !== 'failed'
    ? reply
    : { state: 'failed', ...(reply.free && { free: true }) }
const mailRequest = z.object({ envelope: z.object({ call: z.object({ action: z.literal('mail') }) }) })

function reportHeaders(c: Context) {
  const nonce = randomUUID()
  const language = /^de\b/i.test(c.req.header('accept-language') ?? '') ? 'de' : 'en'
  c.header('referrer-policy', 'no-referrer')
  c.header(
    'content-security-policy',
    `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
  )
  return { nonce, language } as const
}

export function createRelay({
  config,
  db,
  store,
  supplier,
  patience,
  mailSender,
  originSend,
  trackingSend,
  parallel,
  clock = Date.now,
}: {
  config: RelayProfile
  db: Database
  store: RelayStore
  supplier?: SupplierAccount
  patience?: number
  originSend?: Transport
  mailSender?: Parameters<typeof relayMail>[3]
  trackingSend?: Transport
  parallel?: [number, number]
  clock?: () => number
}) {
  const sales = 'mode' in config ? null : config
  const mail = relayMail(sales ?? {}, store, db, mailSender, clock)
  const tracking = config.tracking && relayTracking(config.tracking, db, store, trackingSend, clock)
  const shop =
    sales &&
    purchases({
      config: sales,
      db,
      store,
      supplier: supplier ?? supplierAccount(sales, undefined, priceRefresh(db.entry)),
      ...(patience !== undefined && { patience }),
      ...(parallel && { parallel }),
    })
  // Per address before a signature is proven, per link afterwards.
  const strangers = limiter(60, 600_000)
  const addresses = limiter(3000, 60_000)
  const links = limiter(1200, 60_000)
  const mailQueries = limiter(30, 60_000)
  const fresh = once(2 * clockMs)
  const app = new Hono()

  function answer(nonce: string, body: unknown) {
    const reply = { nonce, at: clock(), body }
    return {
      reply,
      key: config.identity.keyHash,
      signature: signed(config.identity, contexts.reply, reply),
    }
  }

  async function status(caller: Caller, call: Extract<LinkCall, { action: 'status' }>) {
    const state = await store.seen(caller, call.confirmedEpoch === true)
    const { slug, products, rights, supplyCents, ...rest } = await store.status(
      caller,
      shop?.offers(call.catalogue ?? 1) ?? [],
    )
    return LinkStatus.parse({
      state,
      ...rest,
      sellableCents: shop ? shop.sellable(supplyCents, rest) : 0,
      fundsUrl: `${config.cloud}/o/${slug}/funds?connect=${caller.link}`,
      tariff: shop?.tariff() ?? null,
      products: shop ? products : [],
      rights: (shop ? rights : [])
        .filter(
          ({ product }) =>
            (product !== 'text' && product !== 'agent') ||
            products.some((offer) => offer.product === product && !offer.blocked),
        )
        .map((right) => ({
          right,
          signature: signed(config.identity, contexts.right, right),
        })),
      nextRelayKey: config.nextPublicKey,
    })
  }

  async function uses(caller: Caller) {
    const stated = shop ? await store.uses(caller, shop.offers()) : []
    return LinkUses.parse({
      uses: stated.map((use) => ({ use, signature: signed(config.identity, contexts.use, use) })),
    })
  }

  async function run(caller: Caller, call: LinkCall) {
    if (call.action === 'status') return status(caller, call)
    if (call.action === 'uses') return uses(caller)
    if (call.action === 'question-sources') return shop ? shop.questionSources(caller, call.ai) : null
    if (call.action === 'rotate')
      return { state: await store.rotate(caller, keyHash(call.publicKey), call.publicKey) }
    if (call.action === 'leave') return { state: await store.leave(caller) }
    if (call.action === 'origin') return mail.origin(caller, call.origin, originSend)
    if (call.action === 'mail-reports') return mail.reports(caller)
    if (call.action === 'mail-consent' || call.action === 'mail-receipt') {
      if (!mailQueries.count(caller.link)) return null
      return call.action === 'mail-consent'
        ? mail.consent(caller, call)
        : mail.receipt(caller, call.event)
    }
    if (call.action === 'mail-kinds') return mail.kinds(caller)
    if (call.action === 'mail-ready') return mail.offered(caller, call.templates)
    if (call.action === 'mail-answer') return mail.answer(caller, call.receipt)
    if (call.action === 'mail-send') return mail.submit(caller, call)
    if (call.action === 'mail') return mail.deliver(caller, call)
    if (call.action === 'tracking') return tracking ? tracking.run(caller, call.query) : null
    if (!shop) {
      if (
        call.action === 'agent-models' ||
        call.action === 'question-model' ||
        call.action === 'ranking'
      )
        return null
      // A purchase started by a selling relay must be reconciled by that relay.
      // Never tell a retry that an earlier dispatch was refused.
      if ('operation' in call && (await store.sale(caller, call.operation))) return undefined
      return { state: 'refused', reason: 'blocked' }
    }
    switch (call.action) {
      case 'question-model':
        if ((await store.seen(caller, false)) !== 'active') throw new Denied()
        return questionCatalog(await relayModels(db))
      case 'agent-models':
        if ((await store.seen(caller, false)) !== 'active') throw new Denied()
        return relayModels(db)
      case 'ranking':
        return (await store.seen(caller, false)) === 'active' ? shop.ranking() : null
      case 'price':
        return shop.price(call)
      // A restored copy of the installation must not buy, see connect_link_seen.
      case 'open':
        return shop.open(caller, await store.seen(caller, false), call)
      case 'agent-turn':
        return shop.turn(caller, await store.seen(caller, false), call)
      case 'send':
        return reasoned(call, await shop.send(caller, await store.seen(caller, false), call))
      case 'fetch':
        return reasoned(call, await shop.fetch(caller, call))
      case 'read':
        return shop.read(caller, call)
      case 'close':
        return shop.close(caller, call)
    }
  }

  if (tracking) {
    // Visitors never use the signed link or its rate budget. Keep the collector's
    // smaller body limit and its own per-website checks on these four paths.
    const path = '/api/website-analytics'
    const visitors = collector(tracking.options, tracking.sources, tracking.key, false)
    visitors.onError((error, c) => problem(c, error))
    app.use(path + '/*', requestContext)
    app.route(path, visitors)
  }
  app.use(bodyLimit({ maxSize: 1_000_000, onError: (c) => c.json({ error: 'too_large' }, 413) }))
  app.use(async (c, next) => {
    c.header('cache-control', 'no-store')
    // Only our own proxy reaches this port, and it always sets this header.
    const address = c.req.header('x-real-ip') ?? 'local'
    if (c.req.method === 'POST' && (strangers.full(address) || !addresses.count(address)))
      return c.json({ error: 'slow_down' }, 429)
    return next()
  })
  const refuse = (address: string | undefined) => {
    strangers.count(address ?? 'local')
    return { error: 'unauthorized' }
  }

  app.get('/health', async (c) => {
    const alive = await store.alive().catch(() => false)
    return c.json({ status: alive ? 'ok' : 'unavailable' }, alive ? 200 : 503)
  })

  app.get('/v1/mail/reports', (c) => {
    const { language, nonce } = reportHeaders(c)
    return c.html(reportPage(language, nonce))
  })
  app.post('/v1/mail/reports', async (c) => {
    const form = new URLSearchParams(await c.req.text())
    const answer = form.get('answer')
    const proof = form.get('proof') ?? ''
    if (answer === 'preview') {
      const { de, en } = mail.reportWords
      const labels = await mail.preview(proof)
      return labels ? c.json(labels) : c.text(de.expired + ' / ' + en.expired, 400)
    }
    const { language, nonce } = reportHeaders(c)
    if (proof.startsWith('alert-')) {
      if (answer !== 'alerts' || !(await mail.decide(proof, true)))
        return c.html(answerPage(language, nonce, 'alertExpired'), 400)
      return c.html(answerPage(language, nonce, 'alertAccepted'))
    }
    const yes = answer === 'yes'
    if ((!yes && answer !== 'no') || !(await mail.decide(proof, yes)))
      return c.html(answerPage(language, nonce, 'expired'), 400)
    return c.html(answerPage(language, nonce, yes ? 'accepted' : 'declined'))
  })

  // Keep the proof in the fragment, out of request targets and proxy logs.
  app.get(mail.blockPath, (c) => {
    const nonce = randomUUID()
    c.header('referrer-policy', 'no-referrer')
    c.header(
      'content-security-policy',
      `default-src 'none'; script-src 'nonce-${nonce}'; form-action 'self'; frame-ancestors 'none'`,
    )
    return c.html(
      html`<p>${mail.confirm}</p>
        <form method="post">
          <input type="hidden" name="proof" />
          <button hidden name="confirm" value="answer">${mail.answerLabel}</button>
          <button name="confirm" value="stopAlerts">${mail.stopAlerts}</button>
          <button name="confirm" value="resumeAlerts">${mail.resumeAlerts}</button>
          <button name="confirm" value="block">${mail.blockLabel}</button>
          <button name="confirm" value="unblock">${mail.unblockLabel}</button>
        </form>
        <script nonce="${nonce}">
          document.querySelector('input').value = location.hash.slice(1)
          if (location.hash.split('.').length === 5)
            document.querySelector('[value=answer]').hidden = false
          history.replaceState(null, '', location.pathname)
        </script>`,
    )
  })
  app.post(mail.blockPath, async (c) => {
    const form = new URLSearchParams(await c.req.text())
    const action = form.get('confirm')
    if (action === 'answer')
      return (await mail.block(form.get('proof') ?? '', false, true))
        ? c.text(mail.answered)
        : c.text(mail.expired, 400)
    if (action === 'stopAlerts' || action === 'resumeAlerts') {
      const enable = action === 'resumeAlerts'
      if (!(await mail.block(form.get('proof') ?? '', enable, false, true)))
        return c.text(mail.expired, 400)
      return c.text(enable ? mail.alertsResumed : mail.alertsStopped)
    }
    const resume = action === 'unblock'
    if ((!resume && action !== 'block') || !(await mail.block(form.get('proof') ?? '', resume)))
      return c.text(mail.expired, 400)
    return c.text(resume ? mail.unblocked : mail.blocked)
  })
  app.post(mail.hookPath, async (c) => {
    const valid = await mail.webhook(c.req.raw.headers, await c.req.text()).catch(() => null)
    if (valid === null) return c.body(null, 503)
    if (!valid) return c.json(refuse(c.req.header('x-real-ip')), 401)
    return c.body(null, 200)
  })

  // A link preview must never unsubscribe the payer.
  app.get(unsubscribePath + '/:token', (c) => {
    c.header('referrer-policy', 'no-referrer')
    c.header('content-security-policy', "default-src 'none'; form-action 'self'; frame-ancestors 'none'")
    return c.html(
      html`<form method="post">
        <button name="List-Unsubscribe" value="One-Click">${mail.stopLabel}</button>
      </form>`,
    )
  })
  app.post(unsubscribePath + '/:token', async (c) => {
    const resume = c.req.query('resume') === '1'
    const subscription = !resume && (await mail.stop(c.req.param('token') ?? ''))
    if (subscription === 'alerts') return c.text(mail.alertsStopped)
    if (subscription === 'reports') {
      const { de, en } = mail.reportWords
      return c.text(de.declined + ' / ' + en.declined)
    }
    if (!(await mail.preference(c.req.param('token') ?? '', resume))) return c.text(mail.expired, 400)
    if (resume) return c.text(mail.resumed)
    c.header('referrer-policy', 'no-referrer')
    c.header('content-security-policy', "default-src 'none'; form-action 'self'; frame-ancestors 'none'")
    return c.html(
      html`<p>${mail.stopped}</p>
        <form method="post" action="?resume=1"><button>${mail.resumeLabel}</button></form>`,
    )
  })

  app.post('/v1/pair', async (c) => {
    const address = c.req.header('x-real-ip')
    const call = PairCall.safeParse(await c.req.json().catch(() => null)).data
    if (!call) return c.json({ error: 'invalid' }, 400)
    const { pair } = call
    if (!verified(pair.publicKey, contexts.pair, pair, call.signature))
      return c.json(refuse(address), 401)
    // Nobody is known yet. Every new request counts as one of a stranger.
    if (call.action === 'open') strangers.count(address ?? 'local')
    try {
      if (call.action === 'collect')
        return c.json(
          answer(
            pair.id,
            await store.pairCollect(call.pair.id, digest(call.pair.verifier), keyHash(pair.publicKey)),
          ),
        )
      const { renews, ticket, ...open } = call.pair
      if (
        renews &&
        (keyHash(renews.publicKey) !== renews.keyHash ||
          !verified(
            renews.publicKey,
            contexts.renew,
            [open.id, renews.link, open.publicKey],
            renews.signature,
          ))
      )
        return c.json(refuse(address), 401)
      const state = await store.pairOpen({
        ...open,
        keyHash: keyHash(open.publicKey),
        ...(renews && { renews: renews.link, proof: renews.keyHash }),
        ...(ticket && { ticket: digest(ticket) }),
      })
      return c.json(
        answer(
          open.id,
          state === 'open'
            ? { state, approveUrl: `${config.cloud}/connect/${open.id}`, expiresAt: clock() + 900_000 }
            : { state },
        ),
      )
    } catch (error) {
      // The same request twice: its reply was lost, the first one stands.
      if (error instanceof Changed && call.action === 'open')
        return c.json(
          answer(pair.id, {
            state: 'open',
            approveUrl: `${config.cloud}/connect/${pair.id}`,
            expiresAt: clock() + 900_000,
          }),
        )
      if (error instanceof Denied || error instanceof Changed) return c.json(refuse(address), 401)
      logError('connect.pairing_failed', error)
      return c.json({ error: 'unavailable' }, 503)
    }
  })

  app.post('/v1/link', async (c) => {
    const started = Date.now()
    const address = c.req.header('x-real-ip')
    const raw: unknown = await c.req.json().catch(() => null)
    const parsed = SignedCall.safeParse(raw).data
    if (!parsed && mailRequest.safeParse(raw).success)
      return c.json({ error: 'invalid_request', reason: 'own_mail_server_required' }, 400)
    if (!parsed) return c.json({ error: 'invalid' }, 400)
    const { envelope, signature } = parsed
    const { link, installation, key, epoch, nonce, at, call } = envelope
    const caller = { link, installation, key, epoch }
    try {
      const publicKey = await store.signer(caller)
      if (!publicKey || !verified(publicKey, contexts.call, envelope, signature))
        return c.json(refuse(address), 401)
      if (!links.count(link)) return c.json({ error: 'slow_down' }, 429)
      // The signed reply carries our time, so a wrong clock corrects itself.
      if (Math.abs(clock() - at) > clockMs) return c.json(answer(nonce, { state: 'clock' }))
      // Every action may be repeated without harm. This only stops a recorded one.
      if (!fresh(nonce)) return c.json({ error: 'repeated' }, 409)
      const body = await run(caller, call)
      if (body === undefined) return c.json({ error: 'unavailable' }, 503)
      logEvent('info', 'connect.call', { route: call.action, status: 200, ms: Date.now() - started })
      return c.json(answer(nonce, body))
    } catch (error) {
      if (error instanceof Changed) return c.json(answer(nonce, { state: 'refused', reason: 'changed' }))
      if (error instanceof Denied) return c.json(refuse(address), 401)
      logError('connect.call_failed', error, { route: call.action })
      return c.json({ error: 'unavailable' }, 503)
    }
  })
  app.notFound((c) => c.json({ error: 'not_found' }, 404))
  app.onError((error, c) => {
    logError('connect.request_failed', error)
    return c.json({ error: 'unavailable' }, 503)
  })
  return {
    app,
    async sweep(now = clock()) {
      await Promise.all([shop?.sweep(now), tracking?.sweep()])
    },
  }
}
