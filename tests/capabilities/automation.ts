import { scheduleSample } from '@crawlfoundry/contracts/agent/automation'
import { itemSample } from '@crawlfoundry/contracts/agent/items'
import { runSample } from '@crawlfoundry/contracts/agent/runs'
import { automationService, scheduleService, startAudit } from '@crawlfoundry/core'
import type { TestSystem } from '../setup.ts'
import { standard } from '../setup.ts'
import type { Prepared } from './prepared.ts'

// Gives a row the ID an example names, with everything that points to it.
export async function rename(admin: TestSystem['admin'], table: string, from: string, to: string) {
  const { rows } = await admin.query<{ child: string; field: string; name: string }>(
    `SELECT c.conrelid::regclass::text AS child,quote_ident(a.attname) AS field,quote_ident(c.conname) AS name FROM pg_constraint c
     CROSS JOIN LATERAL unnest(c.conkey,c.confkey) AS pair(own,other)
     JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=pair.own
     JOIN pg_attribute b ON b.attrelid=c.confrelid AND b.attnum=pair.other AND b.attname='id'
     WHERE c.contype='f' AND c.confrelid=$1::regclass`,
    [table],
  )
  await admin.query('BEGIN')
  // Both ends change in one transaction, checked at its end.
  for (const { child, name } of rows)
    await admin.query(`ALTER TABLE ${child} ALTER CONSTRAINT ${name} DEFERRABLE`)
  await admin.query('SET CONSTRAINTS ALL DEFERRED')
  for (const { child, field } of [...rows, { child: table, field: 'id' }])
    await admin.query(`UPDATE ${child} SET ${field}=$2 WHERE ${field}=$1`, [from, to])
  await admin.query('COMMIT')
}

// Texts of an answer nobody else can write (tests/capabilities/untrusted.test.ts).
const code = 'a code this server names'
const file = { name: 'the file name this server builds', url: 'an address this server builds' }
const person = 'the ID of a person'
const zone = 'a time zone, checked against the known ones'
const reasons = { reason: code, 'last.reason': code }
const step = 'a sentence this server writes'
const schedule = {
  ...reasons,
  'missing.next': step,
  'rhythm.timezone': zone,
  'alerts.recipients': person,
}
const rows = { 'items.reason': code, 'items.last.reason': code, 'items.missing.next': step }
export const plainTexts: Record<string, Record<string, string>> = {
  'runs.get': { reason: code },
  'runs.list': { 'items.reason': code },
  'runs.cancel': { reason: code },
  'runs.organization.get': { reason: code },
  'runs.organization.list': { 'items.reason': code },
  'runs.organization.cancel': { reason: code },
  ...Object.fromEntries(
    ['get', 'create', 'change', 'pause', 'resume'].map((name) => [
      'automation.schedules.' + name,
      schedule,
    ]),
  ),
  'automation.schedules.preview': {
    'plan.rhythm.timezone': zone,
  },
  'automation.schedules.list': rows,
  'automation.organization.list': rows,
  'automation.schedules.runs': { 'items.reason': code },
  'automation.schedules.run': { reason: code },
  'automation.schedules.calendar': { 'items.scheduleId': 'an ID' },
  'automation.organization.calendar': { 'items.scheduleId': 'an ID' },
  'automation.schedules.state': { 'items.error': code },
  'automation.organization.state': { 'items.error': code },
  'automation.schedules.delete': { 'items.error': code },
  'automation.recipients': { 'items.role': 'a role from a fixed list' },
  'automation.alerts.add': { recipients: person },
  'automation.alerts.change': { recipients: person },
  'items.delete': { 'items.error': code },
  'items.restore': { 'items.error': code },
  'exports.create': file,
  'exports.organization.create': file,
  'exports.kinds': {
    'items.filter': 'the schema of a filter in this server',
    'items.needs': 'names of fields in this server',
  },
}

// Runs work while the website looks as wanted and puts it back afterwards.
async function onWebsite<T>(
  admin: TestSystem['admin'],
  site: string,
  offline: boolean,
  work: () => Promise<T>,
) {
  const put = async (value: boolean | undefined) => {
    await admin.query('ALTER TABLE app.workspace DISABLE TRIGGER USER')
    await admin.query('UPDATE app.workspace SET offline=$2 WHERE id=$1', [site, value])
    await admin.query('ALTER TABLE app.workspace ENABLE TRIGGER USER')
  }
  const {
    rows: [before],
  } = await admin.query<{ offline: boolean }>('SELECT offline FROM app.workspace WHERE id=$1', [site])
  await put(offline)
  try {
    return await work()
  } finally {
    await put(before?.offline)
  }
}

export async function prepare({ admin, app, owner, site }: Prepared) {
  const service = scheduleService(app, { automation: automationService(app) })
  const add = async (name: string, id: string) => {
    const saved = await service.save(owner, site, {
      tool: 'audit',
      name,
      rhythm: { frequency: 'monthly' },
    })
    await rename(admin, 'jobs.automation_schedule', saved.id, id)
    return service.get(owner, site, id)
  }
  const crawl = await add('Technik', scheduleSample.crawl)
  for (const id of [scheduleSample.alert, scheduleSample.spareAlert]) {
    const { id: made } = await service.saveAlert(owner, site, {
      scheduleId: crawl.id,
      alert: { event: 'finished' },
    })
    await rename(admin, 'app.automation_rule', made, id)
  }
  const resting = await add('Technik, Archiv', scheduleSample.resting)
  await service.pause(owner, site, resting.id)
  await add('Technik, Shop', scheduleSample.spare)
  await add('Technik, Blog', itemSample.spare)
  const trashed = await add('Technik, alt', itemSample.trashed)
  await service.remove(owner, site, trashed.id)
  // A sample crawl only starts on a website that is crawled neither live nor from a file.
  const { operationId } = await onWebsite(admin, site, false, () =>
    startAudit(app, owner, site, crypto.randomUUID(), standard),
  )
  await rename(admin, 'jobs.operation', operationId, runSample)
}
