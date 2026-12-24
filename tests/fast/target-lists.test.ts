// State and choice of the lists that can be fetched for one folder or page.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TargetStatus } from '@crawlfoundry/contracts/domain-profile'
import { targetAim, targetCard, targetLines } from '../../apps/web/src/target-lists.ts'

const folder = { scope: 'folder', path: '/blog' } as const
const status = (module: TargetStatus['module'], extra: Partial<TargetStatus> = {}): TargetStatus =>
  TargetStatus.parse({
    module,
    state: 'missing',
    day: null,
    fresh: false,
    own: false,
    reason: null,
    since: null,
    orderId: null,
    chargedCents: null,
    canCancel: false,
    offered: true,
    withheld: false,
    ...extra,
  })

await test('every link and a closed list are listed but not ticked', () => {
  const lines = targetLines(
    [
      status('targetReferrers'),
      status('targetLinks'),
      status('targetKeywords', { withheld: true }),
      status('targetPages', { state: 'running' }),
    ],
    folder,
  )
  assert.deepEqual(
    lines.map((line) => [line.module, line.unticked ?? false]),
    [
      ['targetReferrers', false],
      ['targetLinks', true],
      ['targetKeywords', true],
    ],
  )
})

await test('nothing is offered without an offer of the server, a target or need', () => {
  assert.deepEqual(targetLines([status('targetLinks', { offered: false })], folder), [])
  assert.deepEqual(targetLines([status('targetLinks')], undefined), [])
  assert.deepEqual(targetLines([status('targetLinks', { fresh: true })], folder), [])
})

await test('a closed list is named and never looks like one that was not fetched', () => {
  const aim = (extra: Partial<TargetStatus>) =>
    targetAim([status('targetLinks', extra)], 'targetLinks', folder)
  assert.equal(aim({ offered: false }), undefined)
  assert.partialDeepStrictEqual(aim({ offered: false, withheld: true }), {
    withheld: true,
    line: undefined,
  })
  assert.equal(targetAim([status('targetLinks')], undefined, folder), undefined)
  // The line of a single button is ticked, whoever opens it chose this list.
  assert.equal(aim({})?.line?.unticked, undefined)
})

await test('a failed order keeps its reason and what it charged', () => {
  const failed = status('targetPages', { state: 'failed', reason: 'rejected', chargedCents: 0 })
  assert.partialDeepStrictEqual(targetCard(failed), { state: 'failed', reason: 'rejected' })
  assert.equal(targetAim([failed], 'targetPages', folder)?.chargedCents, 0)
  const unknown = status('targetPages', { state: 'failed', reason: 'rejected' })
  assert.equal(targetAim([unknown], 'targetPages', folder)?.chargedCents, null)
})
