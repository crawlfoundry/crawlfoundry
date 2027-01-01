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
  ReportMailStatus,
  ReportMailWay,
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
  type Database,
  type Principal,
  type Scope,
  type Tx,
} from '@crawlfoundry/database'
import { Fault } from './access.ts'
import { appPaths, appUrl } from './addresses.ts'
import { ReportTarget } from '@crawlfoundry/contracts/connect-link'
import { digest } from './digest.ts'
import { enqueueMail } from './mail.ts'
import { moduleCommand, moduleQuery } from './modules.ts'
import { reportSubject } from './person-mail.ts'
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

export function requestPdf(value?: boolean) {
  if (value && process.env.CF_RENDER_ENABLED !== '1')
    throw new Fault('not_configured', { fields: [{ path: 'pdf', issue: 'not_set_up' }] })
  return value
}

async function connectRecipients(tx: Tx, site: string, delivery: string, origin: string) {
  const result = await reportDelivery.queueConnect(tx, site, delivery, digest(new URL(origin).origin))
  if (!result) throw new Fault('unavailable')
  const labels = ReportTarget.pick({ domain: true })
  const status = ReportMailStatus.extend({ address: MailAddress })
  const parsed = z.array(status.extend(labels.shape)).safeParse(result)
  if (!parsed.success)
    throw new Fault('invalid_request', { fields: [{ path: 'domain', issue: 'invalid' }] })
  // Only the check needs the domain.
  return z.array(status.strip()).parse(parsed.data)
}
const addresses = (list: string[]) => list.map((address) => ({ address, mail: null }))

export const mailPreview = (db: Database, actor: Principal, id: WorkspaceId, language: 'de' | 'en') =>
  moduleQuery(
    'reports',
    db,
    actor,
    WorkspaceId.parse(id),
    z.strictObject({
      way: ReportMailWay,
      subject: z.string().nullable(),
    }),
    async (tx, s) => {
      const way = await reportDelivery.route(tx, s.site)
      return {
        way,
        subject: way === 'connect' ? reportSubject(language, s.domain) : null,
      }
    },
  )

export const mailWay = (db: Database, actor: Principal, id: WorkspaceId) =>
  moduleQuery('reports', db, actor, WorkspaceId.parse(id), ReportMailWay, (tx, s) =>
    reportDelivery.route(tx, s.site),
  )

export const canMail = (db: Database, actor: Principal, id: WorkspaceId) =>
  mailWay(db, actor, id).then((way) => way !== null)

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
  queue: Database['queue'] | null,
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
  appUrl(origin, appPaths.publicReport(link.id, link.secret))

// Takes the addresses of a mail or plan and answers those that wait for a person.
async function waitingFor(tx: Tx, s: Scope, list: string[], known?: string[]) {
  const waiting = await reportDelivery.takeRecipients(tx, s, list, known)
  if (!waiting) throw new Fault('limit_reached')
  return waiting
}

// Now: one link, one outbox message per recipient and the delivery record commit together.
// Later, the worker sends the planned mail with the same delivery ID.
export async function deliver(
  db: Database,
  actor: Principal,
  origin: string,
  id: WorkspaceId,
  report: DocumentId,
  raw: DeliverReport,
  // The same ID never sends twice, the second request meets a conflict.
  { delivery: operation, now = Date.now() }: { delivery?: string; now?: number } = {},
): Promise<DeliveredReport> {
  const input = DeliverReport.parse(raw)
  const delivery = operation ?? input.delivery ?? randomUUID()
  const document = DocumentId.parse(report)
  const note = input.note ?? null
  const result = await moduleCommand(
    'reports',
    db,
    actor,
    WorkspaceId.parse(id),
    async (tx, s, queue) => {
      const waiting = await waitingFor(tx, s, input.recipients)
      if (waiting.length) return DeliveredReport.parse({ state: 'waiting', recipients: waiting })
      // Immediate mail uses the same recipient check and refusal record, without scheduling a job.
      const way = await reportDelivery.route(tx, s.site)
      const connect = way === 'connect'
      if (connect && (input.pdf || note))
        throw new Fault('invalid_request', {
          fields: [{ path: input.pdf ? 'pdf' : 'note', issue: 'own_mail_server_required' }],
        })
      const pdf = requestPdf(input.pdf) ?? false
      const planned = await reportDelivery.planSend(tx, s, document, {
        id: delivery,
        pdf,
        recipients: input.recipients,
        note,
        expiry: input.expiry,
        origin: new URL(origin).origin,
        at: input.at ?? null,
      })
      if (planned === 'not_shared') return planned
      if (planned !== 'ok') throw new Fault(planned)
      if (input.at !== undefined)
        return DeliveredReport.parse({ state: 'planned', id: delivery, at: input.at })
      if (!way) throw new Fault('unavailable')
      const link = newLink(input.expiry, now)
      const stored = await reportLinks.create(tx, s, document, {
        id: link.id,
        digest: link.digest,
        password: null,
        expiresAt: link.expiresAt,
      })
      if ('error' in stored) {
        if (stored.error === 'not_shared') throw new Fault('not_shared', { reason: 'report_private' })
        throw new Fault(stored.error)
      }
      const content = (await reportLinks.lookup(tx, link.id))?.content
      if (!content) throw new Fault('not_found')
      const record = effectiveBrand(await reportDelivery.brand(tx, s))
      const recipients = connect
        ? addresses(input.recipients)
        : await mailReport(
            tx,
            pdf ? null : queue,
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
      if (recorded === 'not_shared') throw new Fault('not_shared', { reason: 'report_private' })
      if (recorded !== 'ok') throw new Fault(recorded)
      if (pdf) await reportDelivery.queuePrint(tx, queue, s.site, delivery)
      const status = connect ? await connectRecipients(tx, s.site, delivery, origin) : undefined
      return DeliveredReport.parse({
        ...(status && { connect: status }),
        state: 'sent',
        link: { ...stored, secret: link.secret },
        queued: recipients.length,
      })
    },
  )
  if (result === 'not_shared') throw new Fault('not_shared', { reason: 'report_private' })
  return result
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
  const { link, queued, connect } = result
  return SentReport.parse({ link, queued, ...(connect && { connect }) })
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
  if ((input.pdf || input.note) && (await reportDelivery.route(tx, s.site)) === 'connect')
    throw new Fault('invalid_request', {
      fields: [{ path: input.pdf ? 'pdf' : 'note', issue: 'own_mail_server_required' }],
    })
  requestPdf(input.pdf)
  const before = await reportDelivery.plan(tx, s, document)
  if (!before) throw new Fault('not_found')
  await waitingFor(tx, s, input.recipients, before.recipients)
  const result = await reportDelivery.savePlan(tx, s, document, input, new URL(origin).origin)
  if (result !== 'ok') throw new Fault(result)
}

type Due = NonNullable<Awaited<ReturnType<typeof reportDelivery.claimSend>>>

// Roll back every outbox entry and queue job before recording a refusal.
async function dispatch(tx: Tx, queue: Database['queue'], { id, expiry, plan }: Due) {
  const link = newLink(expiry, Date.now())
  const url = linkUrl(plan.origin, link)
  let failure: Parameters<typeof reportDelivery.failSend>[2] = 'report'
  try {
    await tx.transaction(async (inner) => {
      const way = await reportDelivery.route(inner, plan.workspaceId)
      if (!way) throw new Fault('unavailable')
      const mails =
        way === 'connect'
          ? addresses(plan.recipients)
          : await mailReport(inner, plan.pdf ? null : queue, { key: id, url, ...plan }, plan.recipients)
      if (!mails) throw new Fault('unavailable')
      const result = await reportDelivery.finishSend(inner, id, link, mails)
      if (result === 'ok') {
        if (way === 'connect') await connectRecipients(inner, plan.workspaceId, id, plan.origin)
        else if (plan.pdf) await reportDelivery.queuePrint(inner, queue, plan.workspaceId, id)
        return
      }
      if (result === 'not_shared' || result === 'recipients') failure = result
      throw new Fault('conflict')
    })
  } catch (error) {
    if (!(error instanceof Fault)) throw error
    if (error.code === 'unavailable' || error.code === 'limit_reached') return false
    if (error.code !== 'conflict' && error.code !== 'invalid_request') throw error
    await reportDelivery.failSend(tx, id, failure)
  }
  return true
}

export async function deliverEdition(tx: Tx, queue: Database['queue'], delivery: string) {
  const due = await reportDelivery.editionPlan(tx, delivery)
  if (due) await dispatch(tx, queue, due)
}

// A full outbox or missing mail server leaves the plan for the next minute.
export async function sendDue(db: Database, signal?: AbortSignal, most = 20) {
  if (!signal?.aborted) await reportDelivery.recoverPrint(db)
  for (let i = 0; i < most && !signal?.aborted; i++) {
    const more = await db.process(async (tx) => {
      const due = await reportDelivery.claimSend(tx)
      return due ? dispatch(tx, db.queue, due) : false
    })
    if (!more) return
  }
}
