import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ActivityChange, ActivityDay, ActivityOverview, Trigger } from '@crawlfoundry/contracts/activity'
import { DataWorkPackage } from '@crawlfoundry/contracts/evidence'
import { requesterOf, taskPages, taskSubject } from '@crawlfoundry/contracts/task-work'
import { activityKinds, OrgView } from '@crawlfoundry/contracts/organization'
import {
  addStates,
  changeText,
  checkParts,
  dayItems,
  jobLook,
  jobName,
  nearDay,
  outcomeParts,
  shownDays,
  subjectText,
  topicNote,
  triggerName,
} from '../../apps/web/src/organization-activity.ts'
import { sourceName } from '../../apps/web/src/agents-labels.ts'
import { translator } from '../../apps/web/src/messages.ts'

const t = translator('de')
const site = '6f0c2b1e-41d7-4b8a-9c35-0a7d5e3f1b21'
const words = {
  t,
  locale: 'de' as const,
  view: OrgView.parse({
    organization: {
      organizationId: site,
      name: 'Studio Nord',
      accessRevision: 'a'.repeat(64),
      revision: 0,
      role: 'owner',
      scope: 'all',
      level: 'manage',
      billing: true,
      solo: true,
    },
    customers: [],
    sites: [{ workspaceId: site, domain: 'garten.example', customerId: null }],
  }),
}
const change = (action: ActivityChange['action'], rest: Record<string, unknown> = {}) =>
  ActivityChange.parse({
    id: site,
    at: 1,
    action,
    target: null,
    before: null,
    after: null,
    workspaceId: null,
    trigger: { by: 'person', name: 'Mira' },
    ...rest,
  })

await test('every kind of change reads as one line', () => {
  for (const action of activityKinds)
    assert.equal(typeof changeText(words, change(action, { target: 'x' })), 'string', action)
  const text = (...args: Parameters<typeof change>) =>
    changeText(words, change(...args)).replace(/\s/g, ' ')
  assert.equal(text('monthlyLimit', { before: 'none', after: '3000' }), 'keine Grenze → 30,00 €')
  assert.equal(
    text('spending', { target: 'jana', before: 'none', after: 'unlimited' }),
    'jana, Keine Ausgaben → Ohne persönliche Grenze',
  )
  assert.equal(
    text('permissions', {
      target: 'jana',
      before: 'member/all/read/false',
      after: 'admin/all/manage/true',
    }),
    'jana, Lesen · Alle Websites → Admin · Alle Websites',
  )
  assert.equal(
    text('leave', { target: 'leon', before: `member/site/read/false/${site}` }),
    'leon, bisher Lesen · Websiteauswahl · garten.example',
  )
  // The website has its own column.
  assert.equal(
    text('assign', { target: 'garten.example', workspaceId: site, after: 'Garten Grün' }),
    'Kunde: Garten Grün',
  )
})

await test('jobs of one kind share a row, single ones another, at the end of the day', () => {
  const trigger = { by: 'schedule', name: null }
  const jobs = (kind: string, ...list: [at: number, status: string][]) => ({
    kind,
    count: list.length,
    states: addStates(list.map(([, status]) => ({ [status]: 1 }))),
    from: list.at(-1)![0],
    to: list[0]![0],
    sites: 1,
    triggers: 1,
    rows: list.map(([at, status]) => ({ id: site, at, status, workspaceId: site, trigger })),
  })
  const day = ActivityDay.parse({
    date: '2026-12-22',
    changeCount: 1,
    taskCount: 1,
    changes: [change('created', { at: 5 })],
    tasks: [{ id: site, workspaceId: site, at: 9, event: 'created', subject: null, trigger }],
    jobs: [
      jobs('audit', [3, 'completed']),
      jobs('serp', [6, 'completed'], [4, 'failed']),
      jobs('metrics', [7, 'running']),
      jobs('tracking', [4, 'completed'], [3, 'completed'], [2, 'completed'], [1, 'completed']),
    ],
  })
  const items = dayItems(day)
  assert.deepEqual(
    items.map(({ key }) => key.split('/')[0]),
    ['created', 'change', 'jobs', 'jobs', 'jobs'],
  )
  const bundles = items.flatMap((item) => ('jobs' in item ? [item.jobs] : []))
  assert.deepEqual(
    bundles.map(({ key, count, kind, further }) => [key, count, kind, further]),
    [
      ['tracking', 4, 'tracking', false],
      ['serp', 2, 'serp', false],
      ['rest', 2, null, true],
    ],
  )
  const rest = bundles[2]
  assert.deepEqual([rest?.from, rest?.to, rest?.sites, rest?.triggers], [3, 7, 1, 1])
  assert.deepEqual(rest?.states, { running: 1, completed: 1 })
})

await test('keyword research and local rankings have names of their own, one or several', () => {
  const name = (kind: 'discovery' | 'area', count: number, language: 'de' | 'en') =>
    translator(language)(jobLook[kind][0], { count })
  assert.equal(jobName(t, 'discovery'), 'Keyword-Ideen')
  assert.equal(jobName(t, 'area'), 'Lokale Rankings')
  assert.equal(name('discovery', 3, 'de'), '3 Abrufe von Keyword-Ideen')
  assert.equal(name('area', 2, 'de'), '2 lokale Messungen')
  assert.equal(name('discovery', 3, 'en'), '3 keyword idea requests')
  assert.equal(name('area', 1, 'en'), 'Local rankings')
})

await test('content comparisons name the job, question and retained target page', () => {
  const question = 'Was kostet die Lieferung?'
  const snapshot = { source: 'comparison', number: 2, topic: 'q1', question }
  const task = (url: string | null) =>
    DataWorkPackage.parse({
      packageId: site,
      workspaceId: site,
      revision: 1,
      createdAt: 1,
      kind: 'data',
      source: 'comparison',
      state: 'open',
      decision: null,
      decidedAt: null,
      after: null,
      before: {
        state: 'retained',
        evidenceId: site,
        expiresAt: 10,
        checkedAt: 1,
        outcome: 'baseline',
        snapshot: { ...snapshot, url },
      },
    })
  const work = task('https://shop.example/versand')
  const en = translator('en')
  assert.equal(jobLook.contentComparison[1], 'compare')
  assert.equal(jobName(t, 'contentComparison'), 'Content-Vergleich')
  assert.equal(en(jobLook.contentComparison[0], { count: 2 }), '2 content comparisons')
  assert.equal(en(sourceName.comparison), 'Content comparison')
  assert.equal(
    subjectText(t, { from: 'data', source: 'comparison', detail: question }),
    'Content-Vergleich · ' + question,
  )
  assert.deepEqual(requesterOf(work), { kind: 'source', source: 'comparison' })
  assert.equal(taskSubject(work), question)
  assert.deepEqual(taskPages(work, 'https://shop.example'), ['https://shop.example/versand'])
  assert.equal(taskSubject(task(null)), question)
  assert.deepEqual(taskPages(task(null), 'https://shop.example'), [])
  const expired: DataWorkPackage = {
    ...work,
    before: { state: 'expired', evidenceId: site, expiresAt: 10 },
  }
  assert.equal(taskSubject(expired), null)
  assert.deepEqual(taskPages(expired, 'https://shop.example'), [])
})

await test('a check without a website counts for the organization and names tool, amount and end', () => {
  const at = Date.UTC(2026, 11, 22, 13, 32)
  const check = {
    kind: 'links' as const,
    number: 7,
    domain: 'fremd.example',
    endedAt: at,
    maximumCents: 25,
    cents: 9,
  }
  const row = {
    id: site,
    workspaceId: null,
    at,
    status: 'completed',
    trigger: { by: 'person', name: 'Mira' },
    check,
  }
  const day = {
    date: '2026-12-22',
    changeCount: 0,
    taskCount: 0,
    changes: [],
    tasks: [],
    jobs: [
      {
        kind: 'domainCheck',
        count: 1,
        states: { completed: 1 },
        from: at,
        to: at,
        sites: 0,
        triggers: 1,
        rows: [row],
      },
    ],
  }
  const [item] = dayItems(ActivityDay.parse(day))
  assert.ok(item && 'jobs' in item)
  assert.deepEqual([item.jobs.kind, item.jobs.sites], ['domainCheck', 0])
  assert.equal(jobName(t, 'domainCheck', { check }), 'Backlink-Check')
  const [paid, ended] = checkParts(words, check)
  assert.equal(paid?.replace(/\s/gu, ' '), '0,09 €')
  assert.match(ended ?? '', /^beendet 22\.12\.26/)
  // While it runs only the most it can cost is known, a played account costs nothing.
  const running = { ...check, endedAt: null, cents: null }
  assert.deepEqual(
    checkParts(words, running).map((part) => part.replace(/\s/gu, ' ')),
    ['höchstens 0,25 €'],
  )
  assert.deepEqual(checkParts(words, { ...running, maximumCents: null }), [])
})

await test('results are named once, counted when they differ and never hide a problem', () => {
  const text = (...args: Parameters<typeof outcomeParts> extends [unknown, ...infer R] ? R : never) =>
    outcomeParts(t, ...args)
      .map((part) => part.text)
      .join(', ')
  assert.equal(text({ completed: 1 }), 'fertig')
  assert.equal(text({ completed: 3 }), 'alle fertig')
  assert.equal(text({ queued: 1, checking: 1 }), 'alle laufen')
  assert.equal(text({ completed: 6, failed: 1 }), '6 fertig, 1 fehlgeschlagen')
  assert.equal(text({ completed: 6, failed: 1 }, 'brief'), '1 fehlgeschlagen')
  assert.equal(text({ completed: 2 }, 'brief'), 'alle fertig')
  assert.equal(
    text({ completed: 2, running: 1, blocked: 1, unresolved: 2 }, 'problems'),
    '1 gesperrt, 2 Ergebnis unklar',
  )
  assert.equal(text({ completed: 2 }, 'problems'), '')
})

await test('a young organization starts with its first day, but at least a week', () => {
  const days = Array.from({ length: 30 }, (_, i) => ({
    date: new Date(Date.UTC(2026, 10, 24 + i)).toISOString().slice(0, 10),
    changes: 0,
    tasks: 0,
    states: {},
  }))
  const shown = (first: string) => {
    const result = shownDays(
      ActivityOverview.parse({
        organizationId: site,
        first,
        days,
        actions: {},
        tasks: { created: 0, applied: 0, declined: 0 },
        kinds: {},
        triggers: [],
      }),
    )
    return [result.days.length, result.young, result.today]
  }
  assert.deepEqual(shown('2026-12-22'), [7, true, '2026-12-23'])
  assert.deepEqual(shown('2026-12-10'), [14, true, '2026-12-23'])
  assert.deepEqual(shown('2026-11-24'), [30, false, '2026-12-23'])
  assert.deepEqual(shown('2026-01-01'), [30, false, '2026-12-23'])
  assert.equal(nearDay(t, '2026-12-22', '2026-12-23'), 'Gestern')
  assert.equal(nearDay(t, '2026-12-21', '2026-12-23'), null)
})

await test('names come only from what is stored', () => {
  assert.equal(triggerName(t, { by: 'person', name: null }), 'Nicht aufgezeichnet')
  assert.equal(triggerName(t, { by: 'schedule', name: 'Mira' }), 'Zeitplan')
  assert.equal(
    triggerName(t, { by: 'connection', client: 'claude-code', kind: 'mcp', name: 'Mira' }),
    'claude-code · Mira',
  )
  assert.equal(
    triggerName(t, Trigger.parse({ by: 'agent', agentId: site, type: 'strategist', name: null })),
    t('agStrategist'),
  )
  assert.equal(subjectText(t, null), null)
  assert.equal(
    subjectText(t, { from: 'audit', rule: 'title_missing', path: '/blog' }),
    'Seitentitel fehlt · /blog',
  )
  assert.equal(
    topicNote(t, { join: 2, leave: 1, dailyLimit: 1, created: 1 }).startsWith('vor allem Team 3'),
    true,
  )
  assert.equal(topicNote(t, {}), 'keine')
})
