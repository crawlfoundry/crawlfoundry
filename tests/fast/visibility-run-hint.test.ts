import assert from 'node:assert/strict'
import { test } from 'node:test'
import { visibilityRunHint } from '../../apps/web/src/visibility-run-hint.ts'

await test('missing answers take priority over the general visibility order hint', () => {
  const busy = { reason: 'busy', missing: 1, empty: 0 } as const
  const access = { ...busy, reason: 'access' } as const
  const balance = { ...busy, reason: 'balance' } as const
  const limit = { ...busy, reason: 'provider_limit' } as const
  assert.equal(visibilityRunHint([busy, access, balance], 'partial'), 'vsGapBalance')
  assert.equal(visibilityRunHint([busy, access], 'partial'), 'vsGapAccess')
  assert.equal(visibilityRunHint([busy, limit], 'partial'), 'vsGapProviderLimit')
  assert.equal(visibilityRunHint([busy], 'partial'), 'vsGapBusy')
  assert.equal(visibilityRunHint([{ ...busy, missing: 0 }], 'unresolved'), 'vsRestHint')
  assert.equal(visibilityRunHint([{ ...busy, reason: null, empty: 1 }], 'partial'), 'vsPartialEmpty')
})
