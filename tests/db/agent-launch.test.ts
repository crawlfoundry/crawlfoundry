import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { z } from 'zod'
import { TaskReview } from '@crawlfoundry/contracts/agents'
import { shiftDay } from '@crawlfoundry/contracts/monitoring'
import { TaskApproved } from '@crawlfoundry/contracts/task-work'
import { decidePackage, getPackage, startAudit } from '@crawlfoundry/core'
import { taskImpact, workImpact } from '@crawlfoundry/core/agent-impact'
import { platformGateway } from '@crawlfoundry/core/agent-loop'
import { searchConsole } from '@crawlfoundry/core/providers'
import { collect, processAudit, summarize, type AuditSource } from '@crawlfoundry/core/worker'
import { impact } from '@crawlfoundry/database'
import { agentMeter, agentWorker, knowledgePort } from '@crawlfoundry/worker/agent'
import { standard } from '../setup.ts'
import { day } from './action-agent-fixture.ts'
import { directTaskFixture } from './agent-direct-fixture.ts'
import { connectSearch } from './index-fixture.ts'

const reply = (value: object) => Promise.resolve(JSON.stringify(value))

// The same audit task must survive planning, approval, a crawl and both
// measurement windows. No external traffic: both provider transports are local.
await test('one agent correction reaches the report with its measured page and settled cost', async () => {
  await using stack = new AsyncDisposableStack()
  const t = await directTaskFixture(stack)
  const { a, app, owner, reader, db, lead, maker, packageId, command, path, post } = t
  const target = { workspaceId: a, packageId }
  const { before } = await getPackage(app, owner, target)
  assert.ok(before.state === 'retained' && before.snapshot?.rule === 'canonical_missing')
  const { domain } = before.snapshot
  const origin = 'https://' + domain
  const page = origin + before.snapshot.path
  const link = `<link rel="canonical" href="${page}">`
  const suggestion = command('propose_instruction', {
    packageId,
    summary: 'Give the page its own canonical link',
    steps: ['Add the link to the head'],
    pages: [{ url: page, before: '', after: link }],
  })
  const request = z.object({
    model: z.literal(t.model),
    tools: z.array(z.object({ function: z.object({ name: z.string() }) })),
  })
  const finish = command('finish', { summary: 'Done' })
  let calls = 0
  const models = platformGateway(t.hub.profile, ({ body }) => {
    const { tools } = request.parse(JSON.parse(body!))
    const action = [t.plan, suggestion][calls++]
    assert.ok(action && tools.some((tool) => tool.function.name === action.function.name))
    return reply({
      id: randomUUID(),
      choices: [{ message: { content: 'Done', tool_calls: [action, finish] } }],
      usage: { prompt_tokens: 90, completion_tokens: 30, cost: '0.01' },
    })
  })
  stack.defer(
    await agentWorker(
      db,
      {
        models,
        meter: agentMeter(db),
        knowledge: knowledgePort(),
        channelOf: () => 'selfhost',
      },
      { slots: 1, every: 150 },
    ),
  )
  // This worker can claim the job between two HTTP requests.
  async function complete(target: typeof maker) {
    const job = await t.submit(target)
    const result = await t.settled(job.wakeId, 'completed', 1)
    await job.replay('settled')
    return result
  }
  await complete(lead)
  const run = await complete(maker)
  const { proposal, revision, briefVersion } = await t.detail()
  assert.ok(proposal?.state === 'ready' && proposal.runId === run)
  assert.equal(proposal.instruction.pages[0]?.after, link)
  const choice = { proposalId: proposal.proposalId, revision, briefVersion }
  const { key, expiresAt } = TaskReview.parse(await post(path + '/review', choice))
  const approval = { target: 'result', ...choice, key, expiresAt }
  await post(path + '/approve', approval, 403, reader)
  assert.equal(TaskApproved.parse(await post(path + '/approve', approval)).status, 'approved')
  const read = async () => (await taskImpact(app, owner, a, packageId)).measurement
  assert.equal(await read(), null, 'approving instructions is not a live change')

  // Apply the suggested markup on the sample site and let the crawler judge it.
  const source: AuditSource = {
    lookup: () => Promise.resolve(null),
    async run(effectId, input, signal) {
      const report = await collect(
        origin,
        effectId,
        input.pageLimit,
        ({ path }) =>
          Promise.resolve({
            ok: true,
            status: 200,
            path,
            redirects: 0,
            html: `<html lang="en"><head>${origin + path === page ? link : ''}</head><body><a href="${page}">Garden</a></body></html>`,
          }),
        signal,
      )
      assert.ok(report.ok)
      const { details, coverage, profiles } = report
      return {
        id: randomUUID(),
        effectId,
        charge: 0,
        details,
        profiles,
        metrics: summarize(details, coverage),
      }
    },
  }
  const epoch = app.installationEpoch
  assert.ok(epoch)
  await connectSearch({ admin: t.admin, epoch }, a, owner.subject)
  const applied = await decidePackage(app, owner, target, { decision: 'applied' })
  assert.equal(applied.state, 'waiting')
  const { operationId } = await startAudit(app, owner, a, randomUUID(), { ...standard, packageId })
  await processAudit(t.shared, source, operationId)
  assert.equal((await getPackage(app, owner, target)).state, 'fixed')
  const initial = await read()
  assert.ok(initial)
  assert.deepEqual(initial.pages, [page])

  const query = z.object({
    startDate: z.string(),
    endDate: z.string(),
    dimensions: z.array(z.string()),
    dimensionFilterGroups: z.array(z.object({ filters: z.array(z.object({ expression: z.string() })) })),
  })
  const search = searchConsole('synthetic-access', (request) => {
    if (request.url.endsWith('/sites'))
      return reply({
        siteEntry: [{ siteUrl: 'sc-domain:' + domain, permissionLevel: 'siteOwner' }],
      })
    assert.ok(request.url.endsWith('/searchAnalytics/query'))
    const input = query.parse(JSON.parse(request.body!))
    const filter = new RegExp(input.dimensionFilterGroups[0]!.filters[0]!.expression)
    assert.ok(filter.test(page))
    if (input.dimensions[0] === 'query') return reply({ rows: [] })
    const rows = []
    for (let date = input.startDate; date <= input.endDate; date = shiftDay(date, 1)) {
      const clicks = filter.test(origin + '/other') ? 50 : date < initial.windows.after.from ? 2 : 3
      rows.push({ keys: [date], clicks, impressions: 100, position: 4 })
    }
    return reply({ rows })
  })
  const measure = async (now: number) => {
    const ticket = await impact.take(app, now)
    assert.ok(ticket && ticket.packageId === packageId)
    assert.ok(await impact.active(app, ticket))
    const observation = await search.impact(ticket.target, ticket.identity.domain, ticket, now)
    await impact.finish(app, ticket, observation, now)
    return read()
  }
  const { liveAt, dueAt } = initial
  const date = new Date(liveAt).toISOString().slice(0, 10)
  const report = () => workImpact(app, owner, a, { period: { from: date, to: date } })
  assert.deepEqual((await measure(liveAt))?.days, { before: 28, after: 0 })
  // Just before midnight in California, including on a daylight saving change.
  const interim = await measure(dueAt - 1)
  assert.equal(interim?.state, 'measuring')
  assert.equal(interim.days.after, 27)
  assert.equal((await report()).current.clicksAfter, null)
  const final = await measure(dueAt)
  assert.equal(final?.state, 'done')
  assert.deepEqual(final.days, { before: 28, after: 28 })
  assert.equal(await impact.take(app, dueAt + day), null)
  const { current, items } = await report()
  assert.equal(items[0]?.packageId, packageId)
  assert.equal(items[0]?.agentId, maker.agentId)
  assert.deepEqual(
    [current.measured, current.counted, current.clicksBefore, current.clicksAfter],
    [1, 1, 56, 84],
  )
  assert.deepEqual([calls, current.cents, current.centsPerChange], [2, 2, 2])
})
