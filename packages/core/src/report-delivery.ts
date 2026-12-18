import { randomUUID } from 'node:crypto'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  BrandState,
  CreatedPublicLink,
  RecipientSuggestions,
  ReportActivity,
  ReportActivityQuery,
  ReportPlan,
  SaveBrand,
  SaveReportPlan,
  SendReport,
  SentReport,
  effectiveBrand,
} from '@crawlfoundry/contracts/shared-reports'
import { MailAddress } from '@crawlfoundry/contracts/mail'
import {
  reportDelivery,
  reportLinks,
  type Database,
  type Principal,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { appUrl } from './addresses.ts'
import { enqueueMail } from './mail.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { newLink } from './report-links.ts'

function requireSession(actor: Principal) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
}

export function brand(db: Database, actor: Principal, id: WorkspaceId) {
  requireSession(actor)
  return moduleQuery('reports', db, actor, WorkspaceId.parse(id), BrandState, (tx, s) =>
    reportDelivery.brand(tx, s),
  )
}

// The contrast rule lives in the ReportBrand contract and is enforced by this parse.
export async function saveBrand(db: Database, actor: Principal, id: WorkspaceId, raw: SaveBrand) {
  requireSession(actor)
  const input = SaveBrand.parse(raw)
  const workspace = WorkspaceId.parse(id)
  const result = await moduleCommand('reports', db, actor, workspace, (tx, s) =>
    reportDelivery.saveBrand(tx, s, input),
  )
  if (result !== 'ok') throw new Fault(result)
  return brand(db, actor, workspace)
}

export function activity(db: Database, actor: Principal, id: WorkspaceId, raw: unknown) {
  requireSession(actor)
  const { ids } = ReportActivityQuery.parse(raw)
  return moduleQuery('reports', db, actor, WorkspaceId.parse(id), ReportActivity, (tx, s) =>
    reportDelivery.activity(tx, s, ids),
  )
}

export function suggestions(db: Database, actor: Principal, id: WorkspaceId) {
  requireSession(actor)
  return moduleQuery('reports', db, actor, WorkspaceId.parse(id), RecipientSuggestions, (tx, s) =>
    reportDelivery.suggestions(tx, s),
  )
}

const mailText = {
  de: (title: string, url: string, agency: string | null, note: string | undefined) =>
    [
      'Guten Tag,',
      '',
      note ?? 'anbei der aktuelle Bericht „' + title + '“.',
      '',
      'Bericht öffnen: ' + url,
      '',
      agency ? 'Viele Grüße\r\n' + agency : 'Viele Grüße',
    ].join('\r\n'),
  en: (title: string, url: string, agency: string | null, note: string | undefined) =>
    [
      'Hello,',
      '',
      note ?? 'here is the latest report “' + title + '”.',
      '',
      'Open the report: ' + url,
      '',
      agency ? 'Best regards\r\n' + agency : 'Best regards',
    ].join('\r\n'),
}

// Sender name and reply-to address of the branding, when they fit a mail header.
function sender(name: string | null, reply: string | null) {
  const clean = name
    ?.replace(/["<>\p{Cc}]/gu, '')
    .trim()
    .slice(0, 120)
  const address = reply ? MailAddress.safeParse(reply) : undefined
  return {
    ...(clean && { senderName: clean }),
    ...(address?.success && { replyTo: address.data }),
  }
}

// One link, one outbox message per recipient and the delivery record commit together.
// A repeated request creates a new link. Nothing is sent without a mail server.
export async function send(
  db: Database,
  actor: Principal,
  origin: string,
  id: WorkspaceId,
  report: DocumentId,
  raw: SendReport,
  now = Date.now(),
) {
  requireSession(actor)
  const input = SendReport.parse(raw)
  const document = DocumentId.parse(report)
  const link = newLink(input.expiry, now)
  const delivery = randomUUID()
  const url = appUrl(origin, '/r/' + link.id + '#' + link.secret)
  const result = await moduleCommand(
    'reports',
    db,
    actor,
    WorkspaceId.parse(id),
    async (tx, s, queue) => {
      const stored = await reportLinks.create(tx, s, document, {
        id: link.id,
        digest: link.digest,
        password: null,
        expiresAt: link.expiresAt,
      })
      if ('error' in stored) throw new Fault(stored.error)
      const content = (await reportLinks.lookup(tx, link.id))?.content
      if (!content) throw new Fault('not_found')
      const language = content.language === 'en' ? 'en' : 'de'
      const agency = content.brand?.agency ?? null
      const subject = (agency ? agency + ': ' : '') + content.title
      const record = effectiveBrand(await reportDelivery.brand(tx, s))
      const from = sender(record?.senderName ?? null, record?.replyTo ?? null)
      const recipients: { address: string; mail: string | null }[] = []
      let mail = true
      for (const address of input.recipients) {
        const queued = await enqueueMail(tx, queue, {
          key: 'report:' + delivery + ':' + address.toLowerCase(),
          to: address,
          subject: subject.slice(0, 200),
          text: mailText[language](content.title, url, agency, input.note),
          ...from,
        })
        if (!queued) mail = false
        recipients.push({ address, mail: queued && 'id' in queued ? queued.id : null })
      }
      if (!mail) throw new Fault('unavailable')
      const recorded = await reportDelivery.record(tx, s, {
        document,
        delivery,
        link: link.id,
        note: input.note ?? null,
        recipients,
      })
      if (recorded !== 'ok') throw new Fault(recorded)
      return { stored, queued: recipients.length }
    },
  )
  return SentReport.parse({
    link: CreatedPublicLink.parse({ ...result.stored, secret: link.secret }),
    queued: result.queued,
  })
}

export function plan(db: Database, actor: Principal, id: WorkspaceId, report: DocumentId) {
  requireSession(actor)
  return moduleQuery('reports', db, actor, WorkspaceId.parse(id), ReportPlan, async (tx, s) => {
    const value = await reportDelivery.plan(tx, s, DocumentId.parse(report))
    if (!value) throw new Fault('not_found')
    return value
  })
}

// The origin is stored with the plan, so the worker writes the right address into each mail.
export async function savePlan(
  db: Database,
  actor: Principal,
  origin: string,
  id: WorkspaceId,
  report: DocumentId,
  raw: SaveReportPlan,
) {
  requireSession(actor)
  const input = SaveReportPlan.parse(raw)
  const workspace = WorkspaceId.parse(id)
  const document = DocumentId.parse(report)
  const result = await moduleCommand('reports', db, actor, workspace, (tx, s) =>
    reportDelivery.savePlan(tx, s, document, input, new URL(origin).origin),
  )
  if (result !== 'ok') throw new Fault(result)
  return plan(db, actor, workspace, document)
}

// A finished edition goes to the recipients of its schedule like a hand delivery: one
// link, one message per recipient. Without a mail server the edition stays unsent.
export async function deliverEdition(
  tx: Tx,
  queue: Database['queue'],
  delivery: string,
  now = Date.now(),
) {
  const target = await reportDelivery.editionPlan(tx, delivery)
  if (!target) return 'same'
  const link = newLink('90d', now)
  const url = appUrl(target.origin, '/r/' + link.id + '#' + link.secret)
  const subject = ((target.agency ? target.agency + ': ' : '') + target.title).slice(0, 200)
  const from = sender(target.senderName, target.replyTo)
  const mails: { address: string; mail: string | null }[] = []
  for (const address of target.recipients) {
    const queued = await enqueueMail(tx, queue, {
      key: 'report:' + delivery + ':' + address.toLowerCase(),
      to: address,
      subject,
      text: mailText[target.language](target.title, url, target.agency, target.note ?? undefined),
      ...from,
    })
    if (!queued) return 'unavailable'
    mails.push({ address, mail: 'id' in queued ? queued.id : null })
  }
  return reportDelivery.deliverEdition(tx, delivery, link, mails)
}
