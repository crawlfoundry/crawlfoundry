// The first setup of an installation without a browser: where it goes on, what it stores and
// where SEO data, AI and emails come from.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ConnectView } from '@crawlfoundry/contracts/connect-installation'
import { SetupSources } from '@crawlfoundry/contracts/provider-settings'
import type { SetupProgress } from '@crawlfoundry/contracts/session'
import type { z } from 'zod'
import { serviceState } from '../../apps/web/src/setup-services.ts'
import { errorLabel, RequestError } from '../../apps/web/src/api-response.ts'
import { firstLocale } from '../../apps/web/src/language.ts'
import { ownAccesses } from '../../apps/web/src/setup-accesses.ts'
import {
  chosen,
  ended,
  keepStep,
  left,
  nextPage,
  openPage,
  pageBefore,
  pagesLeft,
  pausedAt,
  suitedModules,
  wayOf,
} from '../../apps/web/src/setup-progress.ts'
import { suppliersOf, supplyOf } from '../../apps/web/src/setup-supply.ts'

const fresh: SetupProgress = {
  version: 0,
  mode: null,
  last: null,
  done: [],
  skipped: [],
  finished: false,
}

await test('a stopped suggestion service is distinct from a pause or the off switch', () => {
  for (const [reason, state] of [
    ['unavailable', 'bad'],
    ['paused', 'wait'],
    ['disabled', 'off'],
    ['missing', 'off'],
  ] as const)
    assert.equal(serviceState('suggestions', { ready: false, reason }).state, state)
})

await test('a missing source and an intentionally disabled source say different things', () => {
  const hint = (reason: 'missing' | 'disabled') =>
    serviceState('suggestions', { ready: false, reason }).text
  assert.equal(hint('missing'), 'fsSuggestMissing')
  assert.equal(hint('disabled'), 'fsSuggestOff')
})

await test('a reserved crawl address needs a different domain, not a retry', () => {
  const refusal = new RequestError('invalid_request', undefined, {
    fields: [{ path: 'domain', issue: 'host_is_not_a_public_domain' }],
  })
  assert.equal(errorLabel(refusal), 'osUnreachable')
  assert.equal(refusal.retry, 'no')
})

await test('the first language is one of the browser that exists, otherwise English', () => {
  assert.equal(firstLocale(['de-AT', 'en']), 'de')
  assert.equal(firstLocale(['fr-FR', 'de', 'en']), 'de')
  assert.equal(firstLocale(['en-GB', 'de']), 'en')
  assert.equal(firstLocale(['fr', 'pl']), 'en')
  assert.equal(firstLocale([]), 'en')
})

await test('only a platform asks for payments', () => {
  assert.equal(nextPage('providers', 'platform'), 'payments')
  assert.equal(nextPage('providers', 'agency'), 'legal')
  assert.equal(pageBefore('legal', 'platform'), 'payments')
  assert.equal(pageBefore('legal', 'team'), 'providers')
  assert.equal(pageBefore('mode', 'team'), undefined)
  assert.equal(wayOf('mode', 'platform').of, wayOf('mode', 'team').of + 1)
})

await test('the setup goes on where it stopped', () => {
  assert.equal(openPage(fresh), 'mode')
  const mode = left('mode', 'done')(chosen('agency')(fresh))
  assert.deepEqual([mode.mode, mode.last, openPage(mode)], ['agency', 'modules', 'modules'])
  assert.deepEqual(mode.done, ['language', 'code', 'account', 'mode'])
  const skipped = left('modules', 'skipped')(mode)
  assert.deepEqual([skipped.skipped, openPage(skipped)], [['modules'], 'registration'])
  // Done after all: a page never counts twice.
  const again = left('modules', 'done')(skipped)
  assert.deepEqual([again.skipped, again.done.includes('modules')], [[], true])
  const paused = pausedAt('legal')(again)
  assert.deepEqual([openPage(paused), pagesLeft(paused), paused.finished], ['legal', 2, false])
  // The page of the payments is gone with the platform.
  assert.equal(openPage({ ...paused, mode: 'team', last: 'payments' }), 'registration')
  assert.deepEqual([ended(paused).finished, ended(paused).last], [true, 'finish'])
})

await test('another purpose prepares modules and access anew', () => {
  const ready = left('registration', 'done')(left('modules', 'done')(chosen('team')(fresh)))
  assert.deepEqual(chosen('platform')(ready).done, ['language', 'code', 'account'])
  assert.equal(chosen('team')(ready), ready)
  const all = ['keywords', 'reports', 'agents', 'knowledge'] as const
  assert.deepEqual(suitedModules('team', all), ['keywords', 'agents', 'knowledge'])
  assert.deepEqual(suitedModules('platform', all), ['keywords', 'reports'])
  assert.deepEqual(suitedModules('agency', all), all)
})

await test('a conflict reads the newest state and adds the own step to it', async () => {
  const other: SetupProgress = { ...fresh, version: 4, mode: 'team', done: ['legal'], last: 'website' }
  const sent: SetupProgress[] = []
  const api = {
    progress: () => Promise.resolve(other),
    keep: (progress: SetupProgress) => {
      sent.push(progress)
      return progress.version === other.version
        ? Promise.resolve({ ...progress, version: 5 })
        : Promise.reject(new RequestError('conflict'))
    },
  }
  const kept = await keepStep(fresh, left('modules', 'done'), api)
  assert.deepEqual([kept.version, kept.mode, kept.last], [5, 'team', 'registration'])
  assert.ok(kept.done.includes('legal') && kept.done.includes('modules'))
  assert.deepEqual(
    sent.map(({ version }) => version),
    [0, 4],
  )
  // Nothing new costs no request.
  assert.equal(await keepStep(kept, (now) => now, api), kept)
  assert.equal(sent.length, 2)
  await assert.rejects(
    keepStep(fresh, left('mode', 'done'), {
      ...api,
      keep: () => Promise.reject(new RequestError('unavailable')),
    }),
    (error) => error instanceof RequestError && error.code === 'unavailable',
  )
})

type Sources = z.infer<typeof SetupSources>
const offers = { seo: true, answers: true, texts: false, agents: false, mail: false }
const missing = {
  seo: 'missing',
  answers: 'missing',
  texts: 'missing',
  agents: 'missing',
  mail: 'missing',
} as const
const alone: Sources = {
  available: false,
  connected: false,
  offers: { seo: false, answers: false, texts: false, agents: false, mail: false },
  offersModels: [],
  offersSuppliers: [],
  uses: missing,
  providers: [],
}
const today: Sources = { ...alone, available: true, offers, offersSuppliers: ['dataforseo'] }
const complete: Sources = {
  ...today,
  offers: { seo: true, answers: true, texts: true, agents: true, mail: true },
}
const view = (data: 'connect' | 'own_key', answers: 'connect' | 'own_key'): ConnectView => ({
  at: 1,
  available: true,
  reachable: true,
  attempt: null,
  link: {
    id: crypto.randomUUID(),
    payer: 'Studio Nord',
    state: 'active',
    ended: null,
    since: 1,
    contactAt: 1,
    availableCents: 0,
    stopped: null,
    fundsUrl: null,
    monthlyLimit: 10000,
    payerLimit: 10000,
    products: ['organic', 'visibility'],
  },
  monthCents: 0,
  waiting: 0,
  organizations: [],
  uses: {},
  sources: {
    data: { source: data, revision: 1, login: null },
    answers: { source: answers, revision: 1, stored: false },
  },
})

await test('without Connect three own sources stand on the page and nothing names it', () => {
  const supply = supplyOf(alone, undefined)
  assert.deepEqual([supply.offer, supply.open, supply.all], [[], true, false])
  assert.deepEqual(supply.parts, ['seo', 'ai', 'mail'])
  assert.deepEqual(supply.ways, { seo: 'own', ai: 'own', mail: 'own' })
  const seo = supplyOf({ ...alone, uses: { ...missing, seo: 'own' } }, undefined)
  assert.deepEqual(seo.ready, { seo: true, ai: false, mail: false })
  // An offer without availability is none.
  assert.deepEqual(supplyOf({ ...alone, offers }, undefined).offer, [])
})

await test('a fresh installation can pair before any sale, with no fabricated offer', () => {
  const fresh = { ...alone, available: true }
  const choice = supplyOf(fresh, undefined)
  assert.deepEqual([choice.open, choice.all, choice.offer], [false, true, []])
  assert.deepEqual(choice.ready, { seo: false, ai: false, mail: false })
  const own = supplyOf(fresh, undefined, { own: true })
  assert.deepEqual(own.parts, ['seo', 'ai', 'mail'])
  assert.deepEqual(own.ways, { seo: 'own', ai: 'own', mail: 'own' })
  const paired = supplyOf(fresh, view('connect', 'connect'))
  assert.ok(paired.linked && paired.connected)
  assert.deepEqual(paired.ready, choice.ready)
  const seo = supplyOf({ ...today, offers: { ...offers, answers: false } }, view('connect', 'connect'))
  assert.deepEqual(seo.ready, { seo: true, ai: false, mail: false })
  assert.equal(seo.ways.ai, 'own')
})

await test('Connect is chosen where it is offered, and shows exactly what is offered', () => {
  const now = supplyOf(today, undefined)
  assert.deepEqual([now.offer, now.open, now.all], [['seo', 'answers'], false, true])
  // Emails belong to this page even while Connect sends none, the own mail server stands there.
  assert.deepEqual([now.parts, now.ways.mail], [['seo', 'ai', 'mail'], 'own'])
  assert.deepEqual(now.ready, { seo: false, ai: false, mail: false })
  const later = supplyOf(complete, undefined)
  assert.deepEqual(later.offer, ['seo', 'answers', 'texts', 'agents', 'mail'])
  assert.equal(later.ways.mail, 'connect')
  // An own mail server sends everything, so Connect is no longer all there is.
  const server = supplyOf({ ...today, uses: { ...missing, mail: 'own' } }, view('connect', 'connect'))
  assert.deepEqual([server.open, server.all, server.ready.mail], [false, false, true])
  // The same holds where Connect could send them as well.
  const both = supplyOf({ ...complete, uses: { ...missing, mail: 'own' } }, view('connect', 'connect'))
  assert.deepEqual([both.ways.mail, both.ready.mail, both.all], ['own', true, false])
  assert.deepEqual(supplyOf(today, view('connect', 'connect')).ready.seo, true)
})

await test('SE Ranking has a line of its own only where Connect sells it', () => {
  // One supplier needs no name.
  assert.deepEqual([suppliersOf(alone), suppliersOf(today)], [[], []])
  const both: Sources = { ...today, offersSuppliers: ['dataforseo', 'seranking'] }
  assert.deepEqual(suppliersOf(both), [
    { name: 'DataForSEO', text: 'fsSeoWhat' },
    { name: 'SE Ranking', text: 'fsSeoFigures' },
  ])
  // An answer from before knows no suppliers and offers none.
  const before = { ...both, offersSuppliers: undefined }
  assert.deepEqual(SetupSources.parse(before).offersSuppliers, [])
})

await test('own accesses open the three sources and each one can come from Connect', () => {
  const own = supplyOf(today, undefined, { own: true })
  assert.deepEqual([own.open, own.parts], [true, ['seo', 'ai', 'mail']])
  // Connect sends no emails yet, so nothing can be chosen there.
  const mixed = supplyOf(today, undefined, { own: true, ways: { seo: 'connect', mail: 'connect' } })
  assert.deepEqual(mixed.ways, { seo: 'connect', ai: 'own', mail: 'own' })
  assert.equal(
    supplyOf(complete, undefined, { own: true, ways: { mail: 'connect' } }).ways.mail,
    'connect',
  )
  // Whoever has an own access already sees it. A link decides by what the server stored.
  assert.equal(supplyOf({ ...today, uses: { ...missing, seo: 'own' } }, undefined).open, true)
  const linked = supplyOf(today, view('connect', 'own_key'))
  assert.deepEqual([linked.open, linked.ways.seo, linked.ways.ai], [true, 'connect', 'own'])
  assert.deepEqual([linked.ready.seo, linked.ready.ai], [true, false])
  const cancelled = supplyOf(today, view('connect', 'own_key'), { own: false })
  assert.equal(cancelled.open, true)
  assert.deepEqual(cancelled.ways, linked.ways)
  const mail = supplyOf(
    { ...complete, uses: { ...missing, mail: 'connect' } },
    view('connect', 'connect'),
    { own: true, ways: { mail: 'own' } },
  )
  assert.equal(mail.ways.mail, 'own')
  assert.equal(mail.ready.mail, false)
})

await test('the connections name what Connect leaves out, never the mail server of the sources', () => {
  const rows = (sources: Sources, supply: ReturnType<typeof supplyOf>) =>
    ownAccesses(sources, supply, ['agents', 'content'], true)
  const ids = (...of: Parameters<typeof rows>) => rows(...of).map(({ id }) => id)
  assert.deepEqual(ids(today, supplyOf(today, undefined)), [
    'google',
    'bing',
    'crux',
    'openrouter',
    'github',
  ])
  assert.deepEqual(ids(complete, supplyOf(complete, undefined)), ['google', 'bing', 'crux', 'github'])
  assert.deepEqual(ids(alone, supplyOf(alone, undefined)), ['google', 'bing', 'crux', 'github'])
  // GitHub only serves the agents.
  assert.ok(!ownAccesses(alone, supplyOf(alone, undefined), [], true).some(({ id }) => id === 'github'))
  const google: Sources = {
    ...alone,
    providers: [{ provider: 'google', uses: ['searchConsole', 'analytics'], configured: true }],
  }
  const on = rows(google, supplyOf(google, undefined)).filter((row) => row.on)
  assert.deepEqual(
    on.map(({ id }) => id),
    ['google', 'github'],
  )
})
