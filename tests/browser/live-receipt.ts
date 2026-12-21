// Standalone measurement, deliberately outside the routine browser gate.
// Build the local web app first, then run "node tests/browser/live-receipt.ts".
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { Client } from 'pg'
import type { Page, Response } from 'playwright'
import { z } from 'zod'
import { Signal } from '@crawlfoundry/contracts/access'
import { Accepted, Dashboard } from '@crawlfoundry/contracts/audit'
import { startWorker } from '../../tools/local.ts'
import { publicationLog, visibility } from '../../tools/measure-live-stats.ts'
import { round } from '../../tools/stats.ts'
import { product } from './product.ts'

const now = () => performance.timeOrigin + performance.now()
await using p = await product()
const { context, site } = p
const workspace = site.fixture.a
assert.equal(new URL(site.origin).hostname, '127.0.0.1')
await using handles = new AsyncDisposableStack()
handles.defer(await startWorker(site.urls.worker, site.epoch))
const db = new Client({ connectionString: site.urls.migrate })
await db.connect()
handles.defer(() => db.end())
const commits = await publicationLog(db, now)

async function open(page: Page) {
  const frames = new Map<number, number>()
  const sessions = new Set<string>()
  let streams = 0
  let malformed = false
  const network = await context.newCDPSession(page)
  await network.send('Network.enable')
  network.on('Network.eventSourceMessageReceived', (event) => {
    const at = now()
    const result = Signal.safeParse(JSON.parse(event.data))
    if (!result.success || result.data.type !== 'revision') {
      malformed = true
      return
    }
    const version = result.data.versions.find((item) => item.workspaceId === workspace)
    if (!version) return
    sessions.add(result.data.session)
    if (!frames.has(version.revision)) frames.set(version.revision, at)
  })
  page.on('request', (request) => {
    if (request.url() === site.origin + '/api/v1/events') streams++
  })
  await page.setViewportSize({ width: 1440, height: 1800 })
  await page.goto(site.origin + '/#/audit?site=' + workspace)
  // product() already signed in on this tab. Establish its own observed
  // stream even when the previous navigation only changed the route hash.
  if (page === p.page) await page.reload()
  await page.locator('.audit-screen').waitFor()
  assert.equal(await page.locator('.audit-screen .run-picker').count(), 0)
  const deadline = now() + 15000
  while (!frames.size && now() < deadline) await wait(10)
  assert.ok(frames.size > 0, 'Missing initial event stream snapshot')
  assert.equal(await page.evaluate(() => document.hidden), false)
  const navigation = await page.evaluate(() => performance.timeOrigin)
  const initialStreams = streams
  const session = [...sessions][0]
  assert.ok(session)
  return {
    page,
    session,
    frames,
    verify: async () => {
      assert.ok(!malformed && sessions.size === 1, 'Unexpected stream session')
      assert.equal(streams, initialStreams, 'The event stream had to reconnect')
      assert.equal(await page.evaluate(() => performance.timeOrigin), navigation)
    },
  }
}

async function receipt(page: Page) {
  const dashboards: Response[] = []
  page.on('response', (response) => {
    if (response.ok() && response.url() === site.origin + '/api/v1/dashboard') dashboards.push(response)
  })
  // The visible run label overlays the native selection. Get the revision
  // from that tab's dashboard response after timing the visible change.
  const element = await page.waitForFunction(
    () => {
      if (document.hidden) return false
      const picker = document.querySelector('.audit-screen .run-picker')
      const face = picker?.querySelector<HTMLElement>('.run-face')
      const option = picker?.querySelector('select')?.selectedOptions[0]
      const bounds = face?.getBoundingClientRect()
      if (
        !picker ||
        !face ||
        !option?.value ||
        face.firstChild?.textContent !== option.label.split(' · ')[0] ||
        !bounds ||
        !bounds.width ||
        !bounds.height ||
        bounds.left < 0 ||
        bounds.right > innerWidth ||
        bounds.top < 0 ||
        bounds.bottom > innerHeight ||
        !picker.contains(
          document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2),
        ) ||
        !face.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
      )
        return false
      return option.value
    },
    undefined,
    { polling: 'raf', timeout: 30000 },
  )
  const at = now()
  const audit = z.uuid().parse(await element.jsonValue())
  await element.dispose()
  const response = dashboards.at(-1)
  assert.ok(response)
  const data = Dashboard.parse(await response.json())
  const latest = data.sites.find((s) => s.workspaceId === workspace)?.latest
  assert.ok(latest && latest.auditId === audit)
  return { audit, revision: latest.revision, at }
}
const tabs = await Promise.all([p.page, await context.newPage()].map(open))
assert.equal(new Set(tabs.map((tab) => tab.session)).size, 1)
const uri = site.origin + '/api/v1/workspaces/' + workspace + '/audits'
const order = async () => {
  const response = await context.request.post(uri, {
    headers: { origin: site.origin, 'Idempotency-Key': randomUUID() },
    maxRedirects: 0,
    data: { mode: 'sample', pageLimit: 25 },
  })
  assert.equal(response.status(), 202)
  return Accepted.parse(await response.json())
}
const [observations, job] = await Promise.all([
  Promise.all(tabs.map((tab) => receipt(tab.page))),
  order(),
])
const expected = z
  .object({ audit: z.uuid(), revision: z.int() })
  .parse(
    (
      await db.query(
        'SELECT id AS audit,revision FROM data.audit WHERE operation_id=$1 AND workspace_id=$2',
        [job.operationId, workspace],
      )
    ).rows[0],
  )
const publication = commits.get(job.operationId)
assert.ok(publication)
const {
  controllerUpperMs: domUpperMs,
  controllerLowerMs: domLowerMs,
  ...stats
} = visibility(publication, expected, observations)
const frameMs = []
const signalToDomMs = []
for (const [index, tab] of tabs.entries()) {
  await tab.verify()
  const at = tab.frames.get(expected.revision)
  assert.ok(at !== undefined && at >= publication.before, 'Missing publication event')
  const observation = observations[index]
  assert.ok(observation && at <= observation.at, 'Result observed before native publication event')
  frameMs.push(round(at - publication.before))
  signalToDomMs.push(round(observation.at - at))
}
p.clean()
console.log(
  JSON.stringify(
    {
      source: 'local disposable sample, one signed-in test account, two headless Chromium tabs',
      endpoint:
        'visible run label at an animation frame, selected audit ID checked against dashboard and database',
      ...stats,
      domUpperMs,
      domLowerMs,
      domUpperByTabMs: observations.map((entry) => round(entry.at - publication.before)),
      nativeEventUpperByTabMs: frameMs,
      signalToDomByTabMs: signalToDomMs,
    },
    null,
    2,
  ),
)
