import { createHash } from 'node:crypto'
import { instant } from '@crawlfoundry/contracts/agent/common'
import {
  CancelInput,
  Cancelled,
  Editions,
  EditionsInput,
  ProposeInput,
  Recipients,
  Release,
  RemoveRecipientInput,
  ReportOnly,
  Revoked,
  RevokeInput,
  sample,
  SendInput,
  Sending,
  Shared,
  ShareInput,
} from '@crawlfoundry/contracts/agent/reports'
import { publicLinkDays, type ReportDeliveries } from '@crawlfoundry/contracts/shared-reports'
import { addresses, Fault, reportDelivery, reportLinks, sharedReports } from '../index.ts'
import { wrong } from './execute.ts'
import { capability, type Call } from './registry.ts'
import { linkState, recipientKey, recipientRow, releaseOf } from './report-reading.ts'
import { by, open, openFinished, page as link, usual } from './report-shapes.ts'

export const share = capability({
  id: 'reports.share',
  right: 'write',
  outward: true,
  additive: true,
  title: { de: 'Link zu einem Bericht anlegen', en: 'Create a link to a report' },
  text: {
    de: 'Wer den Link hat, sieht den Bericht ohne Anmeldung. Gib Links mit gekauften Rankings nur an den Kunden dieser Website weiter. Die Adresse steht nur in dieser Antwort.',
    en: 'Creates a link that opens without signing in. Share links containing purchased rankings only with this website’s client. The address appears only in this response.',
  },
  input: ShareInput,
  output: Shared,
  rest: { method: 'POST', path: '/reports/{reportId}/links' },
  example: { reportId: sample.report, expiry: '30d' },
  run: async (call, { reportId, expiry = '90d', password }) => {
    const { id, link: path } = await openFinished(call, reportId)
    const created = await reportLinks.createLink(call.db, call.actor, call.site.id, id, {
      ...{ expiry, confirmed: true },
      ...(password !== undefined && { password }),
    })
    return {
      data: {
        linkId: created.id,
        url: addresses.appUrl(call.origin, '/r/' + created.id + '#' + created.secret),
        expiresAt: instant(created.expiresAt ?? 0),
        password: created.password,
      },
      link: path,
    }
  },
})
export const revoke = capability({
  id: 'reports.revoke',
  right: 'write',
  title: { de: 'Link widerrufen', en: 'Revoke a link' },
  text: {
    de: 'Sperrt einen Link sofort. Seine Zähler bleiben sichtbar.',
    en: 'closes a link at once, with linkId from reports_get view links. Its counters stay.',
  },
  input: RevokeInput,
  output: Revoked,
  rest: { method: 'DELETE', path: '/reports/{reportId}/links/{linkId}' },
  example: { reportId: sample.report, linkId: sample.link },
  run: async (call, { reportId, linkId }) => {
    const { db, actor, site } = call
    const { id, link: path } = await open(call, reportId)
    const { items } = await reportLinks.listLinks(db, by(call, 'read'), site.id, id)
    if (!items.some((entry) => entry.id === linkId)) throw new Fault('not_found')
    const state = linkState(await reportLinks.revokeLink(db, actor, site.id, linkId))
    return { data: { linkId, state }, link: path }
  },
})
export const endRelease = capability({
  id: 'reports.end_release',
  right: 'write',
  title: { de: 'Kundenzugang beenden', en: 'End the client access' },
  text: {
    de: 'Nimmt den Bericht aus dem Zugang des Kunden. Freigeben kann ihn wieder nur ein Mensch.',
    en: 'takes the report out of the account of the client. Only a person can release it again.',
  },
  input: ReportOnly,
  output: Release,
  rest: { method: 'DELETE', path: '/reports/{reportId}/release' },
  example: { reportId: sample.report },
  run: async (call, { reportId }) => {
    const { db, actor, site } = call
    const { id, link: path } = await open(call, reportId)
    const state = await sharedReports.state(db, by(call, 'read'), site.id, id)
    if (state.releasedAt === null) return { data: releaseOf(state), link: path }
    const { version, siteRevision } = state
    const after = await sharedReports.change(db, actor, site.id, {
      ...{ id, version, siteRevision, action: 'withdraw', confirmed: true },
    })
    return { data: releaseOf(after), link: path }
  },
})

const day = 86_400_000
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
// The code of a confirmation covers everything the user agreed to and what was sent until then.
const codeOf = ({ connection, site }: Call, value: unknown) =>
  hash([connection.id, site.id, value]).slice(0, 32)
// The delivery takes its ID from the code, so one confirmation never sends two mails.
const deliveryOf = (code: string) => {
  const id = hash(['delivery', code])
  return [
    id.slice(0, 8),
    id.slice(8, 12),
    '8' + id.slice(13, 16),
    '8' + id.slice(17, 20),
    id.slice(20, 32),
  ].join('-')
}
function checkConfirmation(confirm: string, items: ReportDeliveries['items']) {
  const delivery = deliveryOf(confirm)
  const previous = items.find((entry) => entry.id === delivery)
  if (!previous) return
  if (previous.state === 'sent' || previous.state === 'planned') throw wrong('confirm', 'already_sent')
  if (previous.failure === 'not_shared') throw new Fault('not_shared', { reason: 'report_private' })
  if (previous.failure === 'unavailable' || previous.failure === 'limit_reached')
    throw new Fault(previous.failure)
  throw wrong('confirm', previous.failure ?? previous.state)
}
// An address nobody named before waits like one that already waits.
async function statesOf({ db, site, ...call }: Call, list: readonly string[]) {
  const { items } = await reportDelivery.recipients(db, by(call, 'read'), site.id)
  return list.map((address) => {
    const known = items.find((entry) => entry.address.toLowerCase() === address.toLowerCase())
    return {
      address,
      state: known?.state ?? ('waiting' as const),
      known: known !== undefined,
      connect: known?.connect,
    }
  })
}
type Named = Awaited<ReturnType<typeof statesOf>>
const shown = (list: Named) =>
  list.map(({ address, state, connect }) => ({ address, state, ...(connect && { connect }) }))
// Tells the people of the agency about new addresses, so nobody has to ask them separately.
async function announce({ db, actor, site }: Call, list: Named) {
  const fresh = list.filter(({ known }) => !known).map(({ address }) => address)
  if (fresh.length) await reportDelivery.addRecipients(db, actor, site.id, fresh)
}

export const send = capability({
  id: 'reports.send',
  right: 'write',
  outward: true,
  title: { de: 'Bericht per E-Mail senden', en: 'Send a report by email' },
  text: {
    de: 'Zeigt erst Empfänger, Betreff und Bericht und sendet dann mit confirm. Alle Adressen müssen freigegeben sein. Bei gekauften Rankings müssen sie zum Kunden der Website gehören.',
    en: 'mails a finished report with a link. The first answer shows recipients, subject and report and sends nothing. Show it to the user and repeat the call with its confirm to send. If state is waiting, a person must approve the address first. Paid rankings require client access to this website for every address.',
  },
  input: SendInput,
  output: Sending,
  untrusted: ['subject', 'title', 'note'],
  rest: { method: 'POST', path: '/reports/{reportId}/deliveries' },
  example: { reportId: sample.report, recipients: [sample.recipient], note: 'Der Bericht für Oktober.' },
  run: async (call, { reportId, note = null, expiry = '90d', at: later, confirm, ...input }) => {
    const { db, actor, site, origin } = call
    const reader = by(call, 'read')
    const { id, title, version, body, link: path } = await openFinished(call, reportId)
    const { way, subject } = await reportDelivery.mailPreview(
      db,
      reader,
      site.id,
      body.language === 'en' ? 'en' : 'de',
    )
    if (way === 'connect' && (input.pdf || note))
      throw wrong(input.pdf ? 'pdf' : 'note', 'own_mail_server_required')
    const pdf = reportDelivery.requestPdf(input.pdf)
    const { items } = await reportDelivery.deliveries(db, reader, site.id, id)
    if (confirm) checkConfirmation(confirm, items)
    const addressees = input.recipients ?? (await usual(call))
    if (!addressees.length) throw wrong('recipients', 'required')
    const at = later === undefined ? null : Date.parse(later)
    if (at !== null && at <= Date.now()) throw wrong('at', 'in_the_past')
    const list = await statesOf(call, addressees)
    const recipients = shown(list)
    const answer = {
      ...(way && { way }),
      recipients,
      pdf: pdf ?? false,
      subject: subject ?? reportDelivery.mailSubject(body.brand?.agency ?? null, title),
      title,
      period: body.period,
      note,
      at: at === null ? null : instant(at),
      linkWorksUntil: instant((at ?? Date.now()) + publicLinkDays[expiry] * day).slice(0, 10),
      sentBefore: items.filter(({ state }) => state === 'sent').length,
      confirm: null,
      deliveryId: null,
    }
    const waits = async () => {
      await announce(call, list)
      return { data: { ...answer, state: 'waiting' as const }, link }
    }
    if (list.some(({ state }) => state !== 'allowed')) return waits()
    if (!way) throw new Fault('unavailable')
    const code = codeOf(call, [
      ...[id, version, addressees.map((address) => address.toLowerCase()).sort()],
      ...[note, expiry, at, items.length, pdf ?? false],
      ...(way === 'connect' ? [way, subject] : []),
    ])
    if (!confirm) return { data: { ...answer, state: 'confirm' as const, confirm: code }, link: path }
    if (confirm !== code) throw wrong('confirm', 'changed_since_ask_the_user_again')
    const delivery = deliveryOf(code)
    const { state } = await reportDelivery.deliver(
      ...([db, actor, origin, site.id, id] as const),
      {
        ...{ recipients: addressees, expiry, confirmed: true, pdf },
        ...(note !== null && { note }),
        ...(at !== null && { at }),
      },
      { delivery },
    )
    // Somebody took back an address in the meantime.
    if (state === 'waiting') return waits()
    return { data: { ...answer, state, deliveryId: delivery }, link: path }
  },
})
export const editions = capability({
  id: 'reports.editions',
  right: 'write',
  title: { de: 'Empfänger neuer Ausgaben', en: 'Recipients of new editions' },
  text: {
    de: 'Legt fest, wer jede neue Ausgabe eines wiederkehrenden Berichts bekommt. Zeigt es erst und speichert mit confirm.',
    en: 'sets who gets every new edition of a repeating report. Shows it first and saves with confirm, like send. The rhythm itself is set with schedules_save.',
  },
  input: EditionsInput,
  output: Editions,
  untrusted: ['note'],
  rest: { method: 'PUT', path: '/reports/{reportId}/editions' },
  example: { reportId: sample.report, recipients: [sample.recipient] },
  run: async (call, { reportId, recipients: addressees, note = null, confirm, pdf: requested }) => {
    const { db, actor, site, origin } = call
    const reader = by(call, 'read')
    const { id, link: path } = await openFinished(call, reportId)
    const { version, pdf: current } = await reportDelivery.plan(db, reader, site.id, id)
    const { schedule } = await sharedReports.schedule(db, reader, site.id, id)
    const list = await statesOf(call, addressees)
    const way = await reportDelivery.mailWay(db, reader, site.id)
    if (way === 'connect' && (requested || note))
      throw wrong(requested ? 'pdf' : 'note', 'own_mail_server_required')
    const pdf = reportDelivery.requestPdf(requested)
    const answer = {
      ...(way && { way }),
      pdf: pdf ?? current ?? false,
      recipients: shown(list),
      note,
      repeats: schedule?.state === 'active',
    }
    const waits = list.some(({ state }) => state !== 'allowed')
    const code = codeOf(call, [
      id,
      version,
      addressees.map((a) => a.toLowerCase()).sort(),
      note,
      answer.pdf,
      ...(way === 'connect' ? [way] : []),
    ])
    if (!confirm)
      return { data: { ...answer, state: 'confirm' as const, confirm: code }, link: waits ? link : path }
    if (confirm !== code) throw wrong('confirm', 'changed_since_ask_the_user_again')
    await reportDelivery.savePlan(db, actor, origin, site.id, id, {
      ...{ version, recipients: addressees, note, pdf },
    })
    return { data: { ...answer, state: 'saved' as const, confirm: null }, link: waits ? link : path }
  },
})
export const cancel = capability({
  id: 'reports.cancel_delivery',
  right: 'write',
  title: { de: 'Geplanten Versand abbrechen', en: 'Call off a planned mail' },
  text: {
    de: 'Bricht eine geplante Mail ab, bevor sie hinausgeht.',
    en: 'calls off a planned mail before it leaves, with deliveryId from reports_get view deliveries.',
  },
  input: CancelInput,
  output: Cancelled,
  rest: { method: 'DELETE', path: '/reports/{reportId}/deliveries/{deliveryId}' },
  example: { reportId: sample.report, deliveryId: sample.delivery },
  run: async (call, { reportId, deliveryId }) => {
    const { db, actor, site } = call
    const { id, link: path } = await open(call, reportId)
    const { items } = await reportDelivery.deliveries(db, by(call, 'read'), site.id, id)
    if (!items.some((entry) => entry.id === deliveryId.toLowerCase())) throw new Fault('not_found')
    await reportDelivery.cancelDelivery(db, actor, site.id, deliveryId)
    return { data: { deliveryId, state: 'cancelled' as const }, link: path }
  },
})
export const propose = capability({
  id: 'reports.propose_recipients',
  right: 'write',
  additive: true,
  idempotent: true,
  title: { de: 'Empfänger vorschlagen', en: 'Propose recipients' },
  text: {
    de: 'Nennt neue Adressen. Sie bekommen erst Berichte, wenn ein Mensch sie unter link erlaubt.',
    en: 'names new addresses. They get reports only after a person allowed them at link.',
  },
  input: ProposeInput,
  output: Recipients,
  untrusted: ['items.connection'],
  rest: { method: 'POST', path: '/report-recipients' },
  example: { recipients: ['neu@kunde.example'] },
  run: async ({ db, actor, site }, { recipients }) => {
    const { way, items } = await reportDelivery.addRecipients(db, actor, site.id, recipients)
    const names = new Set(recipients.map((address) => address.toLowerCase()))
    return {
      data: {
        way,
        items: items.filter(({ address }) => names.has(address.toLowerCase())).map(recipientRow),
      },
      source: 'entered',
      link,
    }
  },
})
export const removeRecipient = capability({
  id: 'reports.remove_recipient',
  right: 'write',
  title: { de: 'Empfänger entfernen', en: 'Remove a recipient' },
  text: {
    de: 'Entfernt eine Adresse. Sie bekommt auch keine neuen Ausgaben mehr.',
    en: 'takes an address off the list, so it gets no reports and no new editions.',
  },
  input: RemoveRecipientInput,
  output: Recipients,
  untrusted: ['items.connection'],
  rest: { method: 'DELETE', path: '/report-recipients/{recipientId}' },
  example: { recipientId: sample.recipientId },
  run: async (call, { recipientId }) => {
    const { db, actor, site } = call
    const { items } = await reportDelivery.recipients(db, by(call, 'read'), site.id)
    const entry = items.find(({ address }) => recipientKey(address) === recipientId)
    if (!entry) throw new Fault('not_found')
    // A refusal is the decision of a person and stays.
    if (entry.state === 'denied') throw wrong('recipientId', 'refused_by_a_person')
    const { address } = entry
    const after = await reportDelivery.decideRecipient(db, actor, site.id, {
      address,
      decision: 'remove',
    })
    return {
      data: { way: after.way, items: after.items.slice(0, 50).map(recipientRow) },
      source: 'entered',
      link,
    }
  },
})
