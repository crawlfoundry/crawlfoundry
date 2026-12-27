import type { OrganizationId } from '@crawlfoundry/contracts/access'
import { automationService } from '@crawlfoundry/core'
import type { PlainTexts, Prepared } from './prepared.ts'

// A client with a name, a schedule and two of its messages.
export async function prepare({ admin, app, owner, site, org, customer }: Prepared) {
  if (owner.kind !== 'session') throw new Error('The owner signs in with a browser')
  await admin.query(`UPDATE app.customer SET name='Garten Süd' WHERE id=$1`, [customer])
  const plan = await automationService(app).createSchedule(owner, site, {
    toolKind: 'audit',
    name: 'Crawl am Montag',
    scope: { kind: 'audit', mode: 'standard', maxPages: 50 },
    rhythm: { frequency: 'weekly', timezone: 'UTC', timeOfDay: '06:00', startDate: '2026-01-01' },
  })
  const tell = (event: string, title: string, message: string) =>
    admin.query(
      `INSERT INTO app.automation_notification(workspace_id,organization_id,schedule_id,recipient_user_id,event,title,message,created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        site,
        org satisfies string as OrganizationId,
        plan.id,
        owner.subject,
        event,
        title,
        message,
        Date.now() - 60_000,
      ],
    )
  await tell('finished', 'Crawl am Montag: Lauf abgeschlossen', '50 Seiten geprüft.')
  await tell(
    'threshold_reached',
    'Crawl am Montag: Schwellenwert erreicht',
    '„rasen säen“ fiel von 3 auf 12.',
  )
}

// Free texts of an answer that are not marked as untrusted, with the reason (untrusted.test.ts).
const own = 'a name the people of this organization gave'
export const plainTexts: PlainTexts = {
  'sites.list': { 'organization.name': own },
  'sites.overview': { 'areas.figures.name': 'the name of a figure in this server' },
  'sites.context': { 'website.organization': own, next: 'a sentence this server writes' },
  'sites.connections': { providers: 'the services this server knows' },
  'sites.connection': { label: own, 'organization.name': own },
  'sites.card': { 'organization.name': own },
}
