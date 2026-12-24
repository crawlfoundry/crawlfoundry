import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { OrganizationId, WorkspaceId } from '@crawlfoundry/contracts/access'
import { DocumentId, Prompt } from '@crawlfoundry/contracts/documents'
import type { VisibilityTarget } from '@crawlfoundry/contracts/visibility'
import type { Scope } from '@crawlfoundry/database'
import { createVisibilityRegistry } from '../../packages/core/src/providers/visibility.ts'
import { visibilityQuotes } from '../../packages/core/src/visibility-quote.ts'

const scope: Scope = {
  actor: 'first',
  binding: 'session',
  stamp: 'a'.repeat(64),
  org: OrganizationId.parse(randomUUID()),
  site: WorkspaceId.parse(randomUUID()),
  customer: randomUUID(),
  writable: true,
  revision: 1,
  domain: 'garden.example',
  organization: 'Garden',
}
const wallet = { priceVersion: 1, availableCents: 0, limitRemainingCents: null }
const key = randomBytes(32)
const binding = { grantId: randomUUID(), version: 1, priceVersion: 1, validUntil: null }
const model = { apiKey: 'simulated-only-mock-key', eurPerUsd: '1', binding }
const yes = () => Promise.resolve(true)

await test('visibility approvals bind every prompt revision, actor, scope, payer, deadline and installed account', async (t) => {
  const now = Date.now()
  t.mock.timers.enable({ apis: ['Date'], now })
  const registry = createVisibilityRegistry()
  const direct = {
    login: 'test@example.com',
    password: 'fake-password',
    eurPerUsd: '0.92',
    binding: { ...binding, grantId: randomUUID(), validUntil: now + 1500 },
  }
  registry.configure({ openai: model, dataforseo: direct })
  const offers = registry.offersForScope(scope)
  const target: VisibilityTarget = {
    action: 'run-batch',
    prompts: [1, 2].map((version) => ({ prompt: DocumentId.parse(randomUUID()), version })),
    providers: ['openai', 'google_ai_mode'],
  }
  const quote = await visibilityQuotes(key).quote(scope, target, offers, wallet, yes)
  assert.equal(quote.approval.expiresAt, now + 1500)
  assert.equal(quote.quantity, 2)
  // What one answer costs at most, for each line of the window.
  assert.equal(quote.answerMicros?.length, 2)
  assert.ok(quote.answerMicros.every((amount) => amount > 0 && amount * 2 <= 70_000))
  // The own account holds the amount on every limit, so a smaller limit refuses before the consent.
  const affordable = async (limitRemainingCents: number) =>
    (await visibilityQuotes(key).quote(scope, target, offers, { ...wallet, limitRemainingCents }, yes))
      .affordable
  assert.deepEqual([await affordable(6), await affordable(7)], [false, true])
  // Rounded once for the whole run, not for every answer.
  assert.equal(quote.approval.externalMaximumCents, 7)
  assert.equal(quote.totalMaximumCents, 0)
  assert.equal(quote.eurPerUsd, null)
  assert.deepEqual(
    quote.lines.map((l) => l.eurPerUsd),
    ['1', '0.92'],
  )
  assert.ok(!JSON.stringify(quote).includes(direct.binding.grantId))
  const request = {
    ...target,
    request: quote.approval.request,
    approval: quote.approval,
    profiles: quote.lines.map((l) => l.profile),
    priceVersion: quote.priceVersion,
    maximumCents: quote.totalMaximumCents,
    confirmed: true as const,
  }
  const { confirm } = visibilityQuotes(key)
  assert.deepEqual(confirm(scope, request, offers), quote.lines)
  for (const changed of [
    { actor: 'other' },
    { binding: 'other' },
    { stamp: 'b'.repeat(64) },
    { org: OrganizationId.parse(randomUUID()) },
    { site: WorkspaceId.parse(randomUUID()) },
    { customer: randomUUID() },
  ])
    assert.throws(() => confirm({ ...scope, ...changed }, request, offers), { code: 'conflict' })
  for (const prompts of [target.prompts.toReversed(), target.prompts.map((p) => ({ ...p, version: 3 }))])
    assert.throws(() => confirm(scope, { ...request, prompts }, offers), { code: 'conflict' })
  assert.throws(() => confirm(scope, { ...request, approval: undefined }, offers), { code: 'conflict' })
  registry.configure({ openai: { ...model, binding: { ...binding, version: 2 } }, dataforseo: direct })
  const fresh = registry.offersForScope(scope)
  assert.throws(() => confirm(scope, request, fresh), { code: 'conflict' })
  t.mock.timers.tick(1500)
  assert.throws(() => confirm(scope, request, offers), { code: 'conflict' })
  assert.deepEqual(
    registry.offersForScope(scope).map((o) => o.provider),
    ['openai'],
  )
})

await test('grant changes during reservation or final authorization never send the prompt', async () => {
  const prompt = Prompt.parse({
    kind: 'prompt',
    text: 'Wer bietet Hochbeete an?',
    brand: 'Garden',
    market: 'DE',
    language: 'de',
    tracked: false,
  })
  for (const beforeSend of [false, true]) {
    let sent = 0
    const settled: number[] = []
    const registry = createVisibilityRegistry({
      transports: {
        openai: () => {
          sent++
          return Promise.reject(new Error('unexpected dispatch'))
        },
      },
    })
    registry.configure(
      { openai: model },
      {
        reserve: () => {
          if (!beforeSend)
            registry.configure({ openai: { ...model, binding: { ...binding, version: 2 } } })
          return Promise.resolve('ok')
        },
        current: () => Promise.resolve(false),
        settle: (_ref, cost) => {
          settled.push(cost)
          return Promise.resolve(true)
        },
      },
    )
    const offer = registry.offersForScope(scope)[0]!
    const result = await registry.ask('openai', prompt, randomUUID(), yes, scope, offer.profile)
    assert.ok(result.kind === 'failed' && result.confirmedUnbilled)
    assert.deepEqual(settled, [0])
    assert.equal(sent, 0)
  }
})
