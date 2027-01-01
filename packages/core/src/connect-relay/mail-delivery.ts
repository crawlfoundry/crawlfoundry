import { createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import type { ConnectMailSend, ReportTarget } from '@crawlfoundry/contracts/connect-link'
import { groupResetCode, MailAddress } from '@crawlfoundry/contracts/mail'
import type { connectLinks, connectMail } from '@crawlfoundry/database'
import { appPaths, appUrl } from '../addresses.ts'
import { alertCopy } from '../alert-mail.ts'
import { digest } from '../digest.ts'
import { MailError, mailLimitAddress, type SmtpMessage, type SmtpOptions } from '../mail.ts'
import { personMessages, reportSubject } from '../person-mail.ts'
import { ProviderResponse, providerHttp } from '../providers/provider-http.ts'
import { escapeMail, reportHtml } from './report-mail-html.ts'
import type { RelayConfig } from './config.ts'

type Account = NonNullable<RelayConfig['mail']>
type Api = Extract<Account, { apiKey: string }>
type Caller = connectLinks.Caller
type Store = ReturnType<typeof connectMail.relay>

export const reportWords = {
  de: {
    yes: 'Berichte erhalten',
    no: 'Nicht mein Bericht',
    stop: 'Berichte abbestellen',
    ask: 'Möchtest du Berichte per E-Mail erhalten?',
    alertAsk: 'Möchtest du Alarme und Zusammenfassungen per E-Mail erhalten?',
    alertYes: 'Alarme erhalten',
    alertDetail: 'Bestätige nur, wenn du diese Nachrichten erwartest. Du hast 14 Tage Zeit.',
    alertAccepted: 'Du erhältst künftig Alarme und Zusammenfassungen.',
    domain: 'Berichte für ',
    host: 'Versandt über Crawl Foundry von ',
    detail:
      'Du hast 14 Tage Zeit. Wenn du Nein sagst, bekommst du von dieser Organisation keine Berichte mehr.',
    stopDetail: 'Du bestellst alle Berichte dieser Organisation dauerhaft ab.',
    accepted: 'Du erhältst künftig Berichte.',
    declined: 'Du erhältst keine Berichte mehr.',
    expired: 'Dieser Link gilt nicht mehr. Bitte die Agentur um einen neuen Link.',
    block: 'Adresse sperren',
    test: 'Testmail',
    invite: 'Einladung',
    handover: 'Website übernehmen',
    received: 'Website übernommen',
    source: 'Nachricht aus einer selbst betriebenen Installation.',
  },
  en: {
    yes: 'Receive reports',
    no: 'Not my report',
    stop: 'Unsubscribe from reports',
    ask: 'Would you like to receive reports by email?',
    alertAsk: 'Would you like to receive alerts and summaries by email?',
    alertYes: 'Receive alerts',
    alertDetail: 'Only confirm if you expect these messages. You have 14 days to decide.',
    alertAccepted: 'You will receive alerts and summaries.',
    domain: 'Reports for ',
    host: 'Sent via Crawl Foundry from ',
    detail:
      'You have 14 days to decide. If you say no, you will no longer receive reports from this organization.',
    stopDetail: 'You are permanently unsubscribing from all reports from this organization.',
    accepted: 'You will receive reports.',
    declined: 'You will no longer receive reports.',
    expired: 'This link has expired. Ask the agency for a new link.',
    block: 'Block address',
    test: 'Test email',
    invite: 'Invitation',
    handover: 'Accept website',
    received: 'Website received',
    source: 'Message from a self-hosted installation.',
  },
} as const

export async function sendApi(account: Api, message: SmtpMessage, options?: SmtpOptions) {
  let connected = false
  const response = await providerHttp(
    undefined,
    30000,
  )({
    url: 'https://api.resend.com/emails',
    method: 'POST',
    onSecureConnect: () => {
      connected = true
    },
    headers: {
      authorization: 'Bearer ' + account.apiKey,
      'content-type': 'application/json',
      'idempotency-key': message.id,
    },
    body: JSON.stringify({
      from: account.sender,
      to: [message.to],
      subject: message.subject,
      text: message.text,
      html: message.html,
      tags: [{ name: 'dispatch', value: message.id }],
      ...(message.unsubscribe && {
        headers: {
          'List-Unsubscribe': '<' + message.unsubscribe + '>',
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
      }),
    }),
  }).catch((error: unknown) => {
    if (!connected && !(error instanceof ProviderResponse)) throw new MailError('connection')
    throw error
  })
  options?.receipt?.(z.object({ id: z.uuid() }).parse(JSON.parse(response)).id)
}

function equal(a: string, b: string) {
  const bytes = Buffer.from(a)
  return bytes.length === Buffer.byteLength(b) && timingSafeEqual(bytes, Buffer.from(b))
}

export function protections(account: Api, data: Store, clock: () => number) {
  const mac = (value: string) =>
    createHmac('sha256', Buffer.from(account.addressKey, 'hex')).update(value).digest('hex')
  const address = (to: string) => mac(mailLimitAddress(to))
  const scope = (c: Caller, target: ReportTarget) =>
    mac(
      JSON.stringify([
        'reports',
        c.installation,
        c.link,
        target.organization,
        target.domain,
        target.originHash,
        target.to,
      ]),
    )
  const group = (c: Caller, target: ReportTarget) => {
    const team = mac(JSON.stringify(['report-team', c.installation, target.organization]))
    return { team, recipient: mac(JSON.stringify([team, target.domain, address(target.to)])) }
  }
  const proof = (kind: string, ...parts: string[]) => {
    const value = parts.join('.')
    return value + '.' + mac(kind + ':' + value)
  }
  function verify(kind: string, token: string) {
    const limit = kind === 'confirm' ? 700 : 256
    if (token.length > limit) return []
    const parts = token.split('.')
    parts.pop()
    return equal(token, proof(kind, ...parts)) ? parts : []
  }
  const blockUrl = (to: string, at: number, ...parts: string[]) =>
    appUrl(account.origin, '/v1/mail/block#' + proof('block', address(to), String(at), ...parts))
  async function block(token: string, resume: boolean, answer = false, alerts = false) {
    const [key, time, link, event] = verify('block', token)
    if (!key || !time || Number(time) < clock() - 30 * 86400000) return false
    if (answer) return !!link && !!event && data.answer(key, link, event)
    return data.feedback(
      alerts ? digest('alerts:' + key) : key,
      resume ? 'unblock' : 'recipient',
      null,
      null,
      null,
    )
  }
  // Sign only the random reference. A database copy alone cannot authorize a removal.
  function removal(id: string, alerts: boolean) {
    const key = (alerts ? 'alerts-' : 'stop-') + id.replaceAll('-', '')
    return key + mac('removal:' + key)
  }
  function reference(token: string, alerts: boolean) {
    const match = /^(?:alerts|stop)-([a-f0-9]{32})[a-f0-9]{64}$/.exec(token)
    return match && equal(token, removal(match[1]!, alerts)) ? match[1]! : null
  }
  async function preview(token: string) {
    if (token.startsWith('stop-')) {
      const id = reference(token, false)
      const labels = id && (await data.preview(id))
      return labels ? { domain: labels.domain, host: new URL(labels.origin).hostname } : undefined
    }
    const [, , encoded] = verify('confirm', token)
    if (!encoded) return undefined
    const [domain, host] = Buffer.from(encoded, 'base64url').toString().split(' ')
    return domain && host ? { domain, host } : undefined
  }
  function unsubscribe(token: string) {
    const alerts = token.startsWith('alerts-')
    const id = reference(token, alerts)
    return id ? data.stop(id, alerts) : null
  }
  async function decide(token: string, yes: boolean) {
    if (!yes) return token.startsWith('stop-') && (await unsubscribe(token)) === 'reports'
    const alert = token.startsWith('alert-')
    const [binding, event] = alert ? verify('alert-confirm', token.slice(6)) : verify('confirm', token)
    return !!binding && !!event && data.decide(binding, event)
  }
  function answer(c: Caller, receipt: string) {
    const event = receipt.split('.')[0]!
    return equal(receipt, proof('invite:' + c.link, event)) && data.accepted(c, event)
  }
  const member = (c: Caller, to: string) => mac(JSON.stringify(['alerts', c.link, c.installation, to]))
  return {
    mac,
    address,
    scope,
    group,
    proof,
    blockUrl,
    block,
    preview,
    decide,
    answer,
    member,
    removal,
    unsubscribe,
  }
}

type Guard = ReturnType<typeof protections>
function copy(
  c: Caller,
  m: ConnectMailSend,
  origin: string | undefined,
  guard: Guard,
  base: string,
  question?: string,
  removal?: string,
) {
  const w = reportWords[m.language]
  if (question) {
    const binding = guard.member(c, m.to)
    const token = 'alert-' + guard.proof('alert-confirm', binding, question)
    return [w.alertAsk, w.alertDetail, w.alertYes, appUrl(base, appPaths.reportAnswer(token))]
  }
  const host = origin ? new URL(origin).hostname : ''
  const receipt = guard.proof('invite:' + c.link, m.event)
  switch (m.template) {
    case 'confirm':
    case 'report': {
      const binding = guard.scope(c, m)
      const labels = Buffer.from(m.domain + ' ' + host).toString('base64url')
      const stop = appUrl(base, appPaths.reportAnswer(removal!))
      if (m.template === 'confirm')
        return [
          w.ask,
          w.domain + m.domain,
          w.host + host,
          w.detail,
          w.yes,
          appUrl(base, appPaths.reportAnswer(guard.proof('confirm', binding, m.event, labels))),
          w.no,
          stop,
        ]
      return [
        reportSubject(m.language, m.domain),
        appUrl(origin!, appPaths.publicReport(m.linkId, m.token)),
        w.host + host,
        w.stop,
        stop,
      ]
    }
    case 'alert':
    case 'digest':
      return [...alertCopy(m.language, m.template, m), ...(origin ? [appUrl(origin, '/')] : [])]
    case 'invite':
      return [w.invite, host, appUrl(origin!, appPaths.invitation(m.token, receipt))]
    case 'handover':
      return [w.handover, host, appUrl(origin!, appPaths.handover(m.token, receipt))]
    case 'received':
      return [w.received, host, appUrl(origin!, '/')]
    case 'test':
      return [w.test]
    case 'code':
    case 'reset':
    case 'address':
    case 'known':
    case 'taken':
    case 'changed':
    case 'resetAsked':
      return [
        ...personMessages[m.language][m.template],
        ...('code' in m ? [m.template === 'reset' ? groupResetCode(m.code) : m.code] : []),
      ]
  }
}

export function compose(
  c: Caller,
  m: ConnectMailSend,
  guard: Guard,
  base: string,
  at: number,
  origin?: string,
  question?: string,
  removalId?: string,
) {
  const w = reportWords[m.language]
  const details = m.template === 'invite' || m.template === 'handover' ? [c.link, m.event] : []
  const report = m.template === 'report' || m.template === 'confirm'
  const subscription = !question && ['alert', 'digest', 'report'].includes(m.template)
  if ((report || subscription) && !removalId) throw new Error('Missing subscription')
  const removal = removalId && guard.removal(removalId, !report)
  const lines = copy(c, m, origin, guard, base, question, removal)
  const subject = (report ? '' : 'Crawl Foundry · ') + lines[0]!
  if (!report) lines.push(w.source)
  lines.push(w.block, guard.blockUrl(m.to, at, ...details))
  const html = () =>
    lines
      .map((line) => {
        const safe = escapeMail(line)
        if (line.startsWith('https://')) return '<p><a href="' + safe + '">' + safe + '</a></p>'
        return 'code' in m && (line === m.code || line === groupResetCode(m.code))
          ? '<strong>' + safe + '</strong>'
          : '<p>' + safe + '</p>'
      })
      .join('')
  return {
    id: digest('mail-send:' + c.link + ':' + (question ?? m.event)),
    ...(subscription && {
      unsubscribe: appUrl(base, appPaths.mailStop(removal!)),
    }),
    to: m.to,
    subject,
    text: lines.join('\r\n'),
    html: report ? reportHtml(m.language, m.template, lines) : html(),
  }
}

const event = z.object({
  type: z.string(),
  data: z.object({
    to: z.tuple([MailAddress]),
    tags: z.object({ dispatch: z.string().regex(/^[a-f0-9]{64}$/) }),
    email_id: z.uuid().optional(),
    bounce: z.object({ type: z.string() }).optional(),
  }),
})
export async function feedback(
  account: Api,
  headers: Headers,
  body: string,
  clock: () => number,
  guard: Guard,
  data: Store,
) {
  const id = headers.get('svix-id')
  const stamp = headers.get('svix-timestamp')
  if (!id || !stamp || !/^\d+$/.test(stamp) || Math.abs(clock() / 1000 - Number(stamp)) > 300)
    return false
  const expected = createHmac('sha256', Buffer.from(account.webhookSecret.slice(6), 'base64'))
    .update([id, stamp, body].join('.'))
    .digest('base64')
  if (
    !headers
      .get('svix-signature')
      ?.split(' ')
      .some((sig) => equal(sig, 'v1,' + expected))
  )
    return false
  const parsed = event.safeParse(JSON.parse(body))
  if (!parsed.success) return true
  const { type, data: item } = parsed.data
  const kind = type.startsWith('email.') && type.slice(6)
  if (
    kind !== 'sent' &&
    kind !== 'delivered' &&
    kind !== 'complained' &&
    kind !== 'suppressed' &&
    !(kind === 'bounced' && item.bounce?.type === 'Permanent')
  )
    return true
  return (
    (await data.feedback(
      guard.address(item.to[0]),
      kind,
      digest(id),
      item.tags.dispatch,
      item.email_id ?? null,
    )) || true
  )
}
