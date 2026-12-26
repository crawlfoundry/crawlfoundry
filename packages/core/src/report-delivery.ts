import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { WorkspaceId } from '@crawlfoundry/contracts/access'
import { DocumentId } from '@crawlfoundry/contracts/documents'
import {
  BrandState,
  DecideRecipient,
  DeliverReport,
  DeliveredReport,
  RecipientSuggestions,
  ReportActivity,
  ReportActivityQuery,
  ReportDeliveries,
  ReportPlan,
  ReportRecipients,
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
  signup,
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { appUrl } from './addresses.ts'
import { enqueueMail } from './mail.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { newLink } from './report-links.ts'

export function brand(db: Database, actor: Principal, id: WorkspaceId) {
  return moduleQuery('reports', db, actor, WorkspaceId.parse(id), BrandState, (tx, s) =>
    reportDelivery.brand(tx, s),
  )
}

// The contrast rule lives in the ReportBrand contract and is enforced by this parse.
export async function saveBrand(db: Database, actor: Principal, id: WorkspaceId, raw: SaveBrand) {
  const input = SaveBrand.parse(raw)
  const workspace = WorkspaceId.parse(id)
  const result = await moduleCommand('reports', db, actor, workspace, (tx, s) =>
    reportDelivery.saveBrand(tx, s, input),
  )
  // A program names only an address that people know already.
  if (result === 'unknown_reply')
    throw new Fault('invalid_request', {
      fields: [{ path: 'replyTo', issue: 'a_person_has_to_allow_it' }],
    })
  if (result !== 'ok') throw new Fault(result)
  return brand(db, actor, workspace)
}

export function activity(db: Database, actor: Principal, id: WorkspaceId, raw: unknown) {
  const { ids } = ReportActivityQuery.parse(raw)
  return moduleQuery('reports', db, actor, WorkspaceId.parse(id), ReportActivity, (tx, s) =>
    reportDelivery.activity(tx, s, ids),
  )
}

export function suggestions(db: Database, actor: Principal, id: WorkspaceId) {
  return moduleQuery('reports', db, actor, WorkspaceId.parse(id), RecipientSuggestions, (tx, s) =>
    reportDelivery.suggestions(tx, s),
  )
}

// Without a mail server nothing can be sent.
export const canMail = (db: Database, actor: Principal, id: WorkspaceId) =>
  moduleQuery('reports', db, actor, WorkspaceId.parse(id), z.boolean(), (tx) => signup.mailReady(tx))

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

export const mailSubject = (agency: string | null, title: string) =>
  ((agency ? agency + ': ' : '') + title).slice(0, 200)

type Mail = {
  key: string
  url: string
  title: string
  language: 'de' | 'en'
  agency: string | null
  note: string | null
  senderName: string | null
  replyTo: string | null
}
// One outbox message per recipient. Undefined without a mail server, then nothing may be stored.
async function mailReport(
  tx: Tx,
  queue: Database['queue'],
  { key, url, title, language, agency, note, senderName, replyTo }: Mail,
  recipients: string[],
) {
  const mails: { address: string; mail: string | null }[] = []
  for (const address of recipients) {
    const queued = await enqueueMail(tx, queue, {
      key: 'report:' + key + ':' + address.toLowerCase(),
      to: address,
      subject: mailSubject(agency, title),
      text: mailText[language](title, url, agency, note ?? undefined),
      ...sender(senderName, replyTo),
    })
    if (!queued) return undefined
    mails.push({ address, mail: 'id' in queued ? queued.id : null })
  }
  return mails
}
const linkUrl = (origin: string, link: { id: string; secret: string }) =>
  appUrl(origin, '/r/' + link.id + '#' + link.secret)

// Takes the addresses of a mail or plan and answers those that wait for a person.
async function waitingFor(tx: Tx, s: Scope, list: string[], known?: string[]) {
  const waiting = await reportDelivery.takeRecipients(tx, s, list, known)
  if (!waiting) throw new Fault('limit_reached')
  return waiting
}

// Now: one link, one outbox message per recipient and the delivery record commit together.
// Later: the same mail is planned and the worker sends it. A repeated request creates a new
// link. Nothing is sent without a mail server or while a recipient waits for a person.
export function deliver(
  db: Database,
  actor: Principal,
  origin: string,
  id: WorkspaceId,
  report: DocumentId,
  raw: DeliverReport,
  // The same ID never sends twice, the second request meets a conflict.
  { delivery = randomUUID(), now = Date.now() }: { delivery?: string; now?: number } = {},
): Promise<DeliveredReport> {
  const input = DeliverReport.parse(raw)
  const document = DocumentId.parse(report)
  const link = newLink(input.expiry, now)
  const note = input.note ?? null
  return moduleCommand('reports', db, actor, WorkspaceId.parse(id), async (tx, s, queue) => {
    const waiting = await waitingFor(tx, s, input.recipients)
    if (waiting.length) return DeliveredReport.parse({ state: 'waiting', recipients: waiting })
    if (input.at !== undefined) {
      const planned = await reportDelivery.planSend(tx, s, document, {
        id: delivery,
        recipients: input.recipients,
        note,
        expiry: input.expiry,
        origin: new URL(origin).origin,
        at: input.at,
      })
      if (planned !== 'ok') throw new Fault(planned)
      return DeliveredReport.parse({ state: 'planned', id: delivery, at: input.at })
    }
    const stored = await reportLinks.create(tx, s, document, {
      id: link.id,
      digest: link.digest,
      password: null,
      expiresAt: link.expiresAt,
    })
    if ('error' in stored) throw new Fault(stored.error)
    const content = (await reportLinks.lookup(tx, link.id))?.content
    if (!content) throw new Fault('not_found')
    const record = effectiveBrand(await reportDelivery.brand(tx, s))
    const recipients = await mailReport(
      tx,
      queue,
      {
        key: delivery,
        url: linkUrl(origin, link),
        title: content.title,
        language: content.language === 'en' ? 'en' : 'de',
        agency: content.brand?.agency ?? null,
        note,
        senderName: record?.senderName ?? null,
        replyTo: record?.replyTo ?? null,
      },
      input.recipients,
    )
    if (!recipients) throw new Fault('unavailable')
    const recorded = await reportDelivery.record(tx, s, {
      document,
      delivery,
      link: link.id,
      note,
      recipients,
    })
    if (recorded !== 'ok') throw new Fault(recorded)
    return DeliveredReport.parse({
      state: 'sent',
      link: { ...stored, secret: link.secret },
      queued: recipients.length,
    })
  })
}

// The mail of the create dialog. A person allows an address by entering it.
export async function send(
  db: Database,
  actor: Principal,
  origin: string,
  id: WorkspaceId,
  report: DocumentId,
  raw: SendReport,
  now?: number,
) {
  const result = await deliver(db, actor, origin, id, report, SendReport.parse(raw), {
    ...(now !== undefined && { now }),
  })
  if (result.state !== 'sent') throw new Fault('forbidden')
  const { link, queued } = result
  return SentReport.parse({ link, queued })
}

// Mails of one report, sent and planned.
export function deliveries(db: Database, actor: Principal, id: WorkspaceId, report: DocumentId) {
  return moduleQuery('reports', db, actor, WorkspaceId.parse(id), ReportDeliveries, async (tx, s) => {
    const value = await reportDelivery.deliveries(tx, s, DocumentId.parse(report))
    if (!value) throw new Fault('not_found')
    return value
  })
}
export function cancelDelivery(db: Database, actor: Principal, id: WorkspaceId, delivery: string) {
  return moduleCommand('reports', db, actor, WorkspaceId.parse(id), async (tx, s) => {
    const result = await reportDelivery.cancelSend(tx, s, delivery)
    if (result !== 'ok') throw new Fault(result)
  })
}

export function recipients(db: Database, actor: Principal, id: WorkspaceId) {
  return moduleQuery('reports', db, actor, WorkspaceId.parse(id), ReportRecipients, (tx, s) =>
    reportDelivery.recipients(tx, s),
  )
}
// Announces addresses before the first mail, so nobody waits when the report is ready.
export function addRecipients(db: Database, actor: Principal, id: WorkspaceId, raw: string[]) {
  const list = SendReport.shape.recipients.parse(raw)
  return moduleCommand('reports', db, actor, WorkspaceId.parse(id), async (tx, s) => {
    await waitingFor(tx, s, list)
    return ReportRecipients.parse(await reportDelivery.recipients(tx, s))
  })
}
export function decideRecipient(db: Database, actor: Principal, id: WorkspaceId, raw: DecideRecipient) {
  const input = DecideRecipient.parse(raw)
  return moduleCommand('reports', db, actor, WorkspaceId.parse(id), async (tx, s) => {
    const result = await reportDelivery.decide(tx, s, input)
    if (result !== 'ok') throw new Fault(result)
    return ReportRecipients.parse(await reportDelivery.recipients(tx, s))
  })
}

export function plan(db: Database, actor: Principal, id: WorkspaceId, report: DocumentId) {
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
  const input = SaveReportPlan.parse(raw)
  const workspace = WorkspaceId.parse(id)
  const document = DocumentId.parse(report)
  await moduleCommand('reports', db, actor, workspace, (tx, s) =>
    storePlan(tx, s, origin, document, input),
  )
  return plan(db, actor, workspace, document)
}
// An address that waits stays in the plan and receives nothing until a person allows it.
export async function storePlan(
  tx: Tx,
  s: Scope,
  origin: string,
  document: DocumentId,
  input: SaveReportPlan,
) {
  const before = await reportDelivery.plan(tx, s, document)
  if (!before) throw new Fault('not_found')
  await waitingFor(tx, s, input.recipients, before.recipients)
  const result = await reportDelivery.savePlan(tx, s, document, input, new URL(origin).origin)
  if (result !== 'ok') throw new Fault(result)
}

// A finished edition goes to the allowed recipients of its schedule like a hand delivery: one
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
  const url = linkUrl(target.origin, link)
  const mails = await mailReport(tx, queue, { key: delivery, url, ...target }, target.recipients)
  return mails ? reportDelivery.deliverEdition(tx, delivery, link, mails) : 'unavailable'
}

// Mails for later that are due, a few per minute. Each one commits on its own.
export async function sendDue(db: Database, signal?: AbortSignal, most = 20) {
  for (let i = 0; i < most && !signal?.aborted; i++) {
    const more = await db.process(async (tx) => {
      const due = await reportDelivery.claimSend(tx)
      if (!due) return false
      const { id, expiry, plan: target } = due
      const link = newLink(expiry, Date.now())
      const url = linkUrl(target.origin, link)
      const mails = await mailReport(tx, db.queue, { key: id, url, ...target }, target.recipients)
      // The mail server went away between claim and queue. The next minute tries again.
      return !!mails && (await reportDelivery.finishSend(tx, id, link, mails)) === 'ok'
    })
    if (!more) return
  }
}
