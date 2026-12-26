import assert from 'node:assert/strict'
import { sample } from '@crawlfoundry/contracts/agent/visitors-api'
import { aiVisits, connectVisitors, saveBehavior, savePeriod, traffic } from '../db/measured-fixture.ts'
import type { PlainTexts, Prepared } from './prepared.ts'

const advice = 'advice of this product'
export const plainTexts: PlainTexts = {
  'visitors.behavior': { 'items.advice': advice },
  'visitors.behavior_page': { 'activity.advice': advice },
  'visitors.connect_link': { url: 'an address this server builds' },
}

// The own counter with a stored report, visits from AI services and behavior.
export async function prepare({ admin, site }: Prepared) {
  const {
    rows: [installation],
  } = await admin.query<{ epoch: string }>('SELECT epoch FROM app.installation')
  assert.ok(installation)
  const t = { admin, epoch: installation.epoch }
  const source = await connectVisitors(t, site, sample.source)
  const { current, previous } = traffic
  await savePeriod(t, source, 30, { kind: 'traffic', current, previous, ai: aiVisits })
  await saveBehavior(t, source, [
    { path: '/rosen', event: 'view', target: '', n: 40 },
    { path: '/rosen', event: '75', target: '', n: 30 },
    { path: '/rosen', event: 'dead', target: '12', n: 8 },
  ])
}
