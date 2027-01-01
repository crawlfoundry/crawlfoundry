import { randomBytes } from 'node:crypto'
import {
  ConnectMailKinds,
  ConnectMailTemplate,
  type ConnectMailSend,
  type ConnectMailSendReply,
  type ReportTarget,
  type ConnectMail,
  type ConnectMailReply,
} from '@crawlfoundry/contracts/connect-link'
import { MailAddress } from '@crawlfoundry/contracts/mail'
import { connectMail, type connectLinks, type Database } from '@crawlfoundry/database'
import { digest } from '../digest.ts'
import { logEvent } from '../log.ts'
import { MailError, type SmtpMessage, type SmtpOptions } from '../mail.ts'
import { ProviderResponse, type Transport } from '../providers/provider-http.ts'
import { compose, feedback, protections, reportWords, sendApi } from './mail-delivery.ts'
import { checkOrigin } from './origin.ts'
import { noticeOperator } from '../operator-notice.ts'
import type { RelayConfig } from './config.ts'

const messages = {
  de: {
    1: ['Dein Bericht ist fertig', 'Du findest ihn unter Berichte.'],
    2: ['Dein Audit ist fertig', 'Öffne das Audit, um die Ergebnisse zu sehen.'],
    3: ['Dein Auftrag ist fertig', 'Öffne deine Installation, um die Ergebnisse zu sehen.'],
    4: ['Hinweis für den Betreiber', 'Prüfe die letzten Meldungen in deiner Installation.'],
    5: ['Dein Guthaben wird knapp', 'Prüfe dein Guthaben und deine Grenzen.'],
    stop: 'Hinweise abbestellen',
    resume: 'Hinweise wieder senden',
    resumed: 'Du erhältst wieder Hinweise.',
    expired: 'Dieser Link gilt nicht mehr.',
    stopped: 'Du hast die Hinweise abbestellt.',
  },
  en: {
    1: ['Your report is ready', 'You can find it under Reports.'],
    2: ['Your audit is ready', 'Open the audit to see the results.'],
    3: ['Your job is complete', 'Open your installation to see the results.'],
    4: ['Operator notice', 'Check the latest notices in your installation.'],
    5: ['Your balance is low', 'Check your balance and limits.'],
    stop: 'Unsubscribe from notices',
    resume: 'Resume notices',
    resumed: 'You will receive notices again.',
    expired: 'This link is no longer valid.',
    stopped: 'You have unsubscribed from notices.',
  },
} as const

function definitelyRejected(error: unknown) {
  if (error instanceof ProviderResponse)
    return error.status >= 400 && error.status < 500 && ![408, 409].includes(error.status)
  return error instanceof MailError && !error.uncertain
}

export const unsubscribePath = '/v1/mail/unsubscribe'
export function relayMail(
  config: Pick<RelayConfig, 'mail'>,
  store: connectLinks.RelayStore,
  db: Database,
  send: (
    account: NonNullable<RelayConfig['mail']>,
    message: SmtpMessage,
    options?: SmtpOptions,
  ) => Promise<void> = (account, message, options) => {
    if (!('apiKey' in account)) throw new MailError('setup')
    return sendApi(account, message, options)
  },
  clock = Date.now,
) {
  const account = config.mail && 'apiKey' in config.mail ? config.mail : null
  const data = connectMail.relay(db)
  const guard = account && protections(account, data, clock)
  const active = async (c: connectLinks.Caller) => !!guard && (await store.seen(c, false)) === 'active'
  const notify = (link: string, event: string) => noticeOperator(db, { kind: 'relay', link, event })
  const pending = new Map<string, Promise<ConnectMailSendReply>>()
  async function submit(c: connectLinks.Caller, m: ConnectMailSend): Promise<ConnectMailSendReply> {
    if (!guard || !account || !(await active(c))) return { state: 'refused', reason: 'paused' }
    const member = m.template === 'alert' || m.template === 'digest'
    const retry = guard.mac(JSON.stringify([c, member ? { ...m, originHash: undefined } : m]))
    const before = pending.get(retry)
    if (before) return before
    const task = deliverTemplate(c, m, retry)
    pending.set(retry, task)
    try {
      return await task
    } finally {
      pending.delete(retry)
    }
  }
  async function deliverTemplate(
    c: connectLinks.Caller,
    m: ConnectMailSend,
    retry: string,
  ): Promise<ConnectMailSendReply> {
    if (!guard || !account) return { state: 'refused', reason: 'paused' }
    const member = m.template === 'alert' || m.template === 'digest'
    const customer = m.template === 'report' || m.template === 'confirm'
    const scope = member ? guard.member(c, m.to) : customer ? guard.scope(c, m) : undefined
    const hash = 'originHash' in m ? m.originHash : undefined
    const result = await data.open(
      c,
      m.event,
      m.template,
      guard.address(m.to),
      retry,
      scope,
      hash,
      member ? { team: digest(m.to.toLowerCase()) } : customer ? guard.group(c, m) : undefined,
      customer ? m.domain : undefined,
    )
    if (result.state === 'checking') return { state: 'pending' }
    if (result.state !== 'sending') return result
    const event = result.question ?? m.event
    const origin = result.origin && digest(result.origin) === hash ? result.origin : undefined
    let accepted: boolean | null = false
    let again = false
    if (!('token' in m || m.template === 'received' || m.template === 'confirm') || origin) {
      try {
        await send(
          account,
          compose(c, m, guard, account.origin, result.created!, origin, result.question, result.removal),
        )
        accepted = true
      } catch (error) {
        if (customer || result.question) {
          if (!definitelyRejected(error)) accepted = null
        } else {
          again =
            (error instanceof ProviderResponse && (error.status === 429 || error.status >= 500)) ||
            (error instanceof MailError && !error.uncertain && error.failure === 'connection')
        }
        logEvent('warn', 'connect.mail_failed', { operationId: m.event, code: 'unavailable' })
      }
    }
    const reply = await data.finish(c, event, accepted, again ? retry : null)
    if (result.warn || 'warn' in reply || reply.state === 'refused') await notify(c.link, event)
    if (result.question && reply.state === 'refused')
      return { state: 'refused', reason: 'recipient_limit' }
    if (result.question && (reply.state === 'sent' || reply.state === 'unclear'))
      return { state: 'refused', reason: 'confirmation_pending' }
    return reply.state === 'sent' ? { state: 'sent' } : reply
  }
  const refused = { state: 'refused', reason: 'rejected' } as const
  async function deliver(caller: connectLinks.Caller, notice: ConnectMail): Promise<ConnectMailReply> {
    if (!account || !guard) return { state: 'refused', reason: 'mail_unavailable' }
    const state = await store.seen(caller, false)
    if (state === 'ended') return { state: 'refused', reason: 'forbidden' }
    if (state !== 'active') return { state: 'refused', reason: 'mail_unavailable' }
    const token = randomBytes(32).toString('hex')
    const offer = await data.offer(caller)
    const address = offer.recipient ?? ''
    const result = await data.notice(
      caller,
      notice,
      digest(token),
      digest(caller.link + address.toLowerCase()),
      guard.address(address),
    )
    // The durable claim precedes SMTP. Even an uncertain acceptance is never submitted again.
    if (result.state !== 'sending') return result
    const to = MailAddress.safeParse(result.recipient)
    const words = messages[notice.language]
    const [title, body] = words[notice.template]
    const url = new URL(unsubscribePath + '/' + token, account.origin).href
    let receipt: string | null = null
    let outcome: 'failed' | 'sent' | 'retry' = 'failed'
    if (to.success) {
      try {
        await send(
          account,
          {
            id: digest('mail:' + caller.link + ':' + notice.event),
            to: to.data,
            subject: 'Crawl Foundry · ' + title,
            text: [
              title,
              body,
              '',
              words.stop,
              url,
              reportWords[notice.language].block,
              guard.blockUrl(to.data, clock()),
            ].join('\r\n'),
            unsubscribe: url,
          },
          {
            timeout: 30_000,
            receipt: (id) => {
              receipt = id
            },
          },
        )
        outcome = 'sent'
      } catch (error) {
        const code = error instanceof MailError ? error.failure : 'unavailable'
        logEvent('warn', 'connect.mail_failed', { operationId: notice.event, code })
        if (error instanceof MailError && !error.uncertain && !receipt) outcome = 'retry'
      }
    }
    const resultState = await store.mailFinish(
      caller,
      notice.event,
      outcome === 'retry' && notice.lastAttempt ? 'exhausted' : outcome,
      receipt,
    )
    if (resultState === 'retry') return { state: 'pending' }
    if (resultState === 'sent_warn' || result.warn) await notify(caller.link, notice.event)
    if (resultState === 'sent' || resultState === 'sent_warn') return { state: 'sent' }
    if (resultState === 'failed' || resultState === 'exhausted')
      await noticeOperator(db, { kind: 'relay', link: caller.link, event: notice.event })
    return resultState === 'exhausted' ? { state: 'pending' } : refused
  }
  return {
    deliver,
    stopLabel: [messages.de.stop, messages.en.stop].join(' / '),
    stopped: [messages.de.stopped, messages.en.stopped].join(' / '),
    async offered(c: connectLinks.Caller, templates?: true) {
      const offer = (await active(c)) ? await data.offer(c) : null
      const ready =
        !!offer?.recipient && !!guard && !(await data.blocked(guard.address(offer.recipient)))
      return templates
        ? { ready, templates: offer?.templates ? ConnectMailTemplate.options : [] }
        : ready
    },
    submit,
    origin: async (c: connectLinks.Caller, origin: string, send?: Transport) =>
      guard ? checkOrigin(data, store, c, origin, send) : { verified: false, templates: [] },
    kinds: async (c: connectLinks.Caller) =>
      (await active(c)) ? ConnectMailKinds.nullable().parse(await data.kinds(c)) : null,
    reports: async (c: connectLinks.Caller) =>
      (await active(c)) && (await data.offer(c)).templates ? { templates: ['confirm', 'report'] } : null,
    consent: async (c: connectLinks.Caller, target: ReportTarget) =>
      guard && (await active(c))
        ? data.consent(
            c,
            guard.address(target.to),
            guard.scope(c, target),
            guard.group(c, target).recipient,
          )
        : null,
    receipt: async (c: connectLinks.Caller, event: string) =>
      (await active(c)) ? data.receipt(c, event) : null,
    preview: (proof: string) => guard?.preview(proof),
    reportWords,
    decide: (proof: string, yes: boolean) => guard?.decide(proof, yes) ?? false,
    answer: (c: connectLinks.Caller, receipt: string) => guard?.answer(c, receipt) ?? false,
    blockPath: '/v1/mail/block',
    hookPath: '/v1/mail/webhook',
    confirm: 'Was möchtest du tun? / What would you like to do?',
    answerLabel: 'Antwort bestätigen / Confirm reply',
    answered: 'Antwort bestätigt / Reply confirmed',
    stopAlerts: 'Alarme abbestellen / Unsubscribe from alerts',
    resumeAlerts: 'Alarme wieder erhalten / Resume alerts',
    alertsResumed: 'Alarme wieder aktiviert / Alerts resumed',
    alertsStopped: 'Alarme abbestellt / Unsubscribed from alerts',
    blockLabel: 'Adresse sperren / Block address',
    unblockLabel: 'Adresse freigeben / Unblock address',
    blocked: 'Adresse gesperrt / Address blocked',
    unblocked: 'Adresse freigegeben / Address unblocked',
    block: async (proof: string, resume: boolean, answer = false, alerts = false) =>
      !!guard && guard.block(proof, resume, answer, alerts),
    webhook: async (headers: Headers, body: string) => {
      if (!guard || !account) return false
      const result = await feedback(account, headers, body, clock, guard, data)
      if (typeof result === 'object') await notify(result.link, result.event)
      return !!result
    },
    resumeLabel: [messages.de.resume, messages.en.resume].join(' / '),
    resumed: [messages.de.resumed, messages.en.resumed].join(' / '),
    expired: [messages.de.expired, messages.en.expired].join(' / '),
    stop: (token: string) => guard?.unsubscribe(token) ?? null,
    preference: async (token: string, resume: boolean) =>
      /^[0-9a-f]{64}$/.test(token) && store.mailPreference(digest(token), resume),
  }
}
