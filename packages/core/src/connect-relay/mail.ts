import { randomBytes, randomUUID } from 'node:crypto'
import type { ConnectMail, ConnectMailReply } from '@crawlfoundry/contracts/connect-link'
import { MailAddress } from '@crawlfoundry/contracts/mail'
import type { connectLinks, Database } from '@crawlfoundry/database'
import { digest } from '../digest.ts'
import { logEvent } from '../log.ts'
import { MailError, sendSmtp } from '../mail.ts'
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

export const unsubscribePath = '/v1/mail/unsubscribe'
export function relayMail(
  config: Pick<RelayConfig, 'mail'>,
  store: connectLinks.RelayStore,
  db: Database,
  send = sendSmtp,
) {
  const account = config.mail
  const refused = { state: 'refused', reason: 'rejected' } as const
  async function deliver(caller: connectLinks.Caller, notice: ConnectMail): Promise<ConnectMailReply> {
    if (!account) return { state: 'refused', reason: 'mail_unavailable' }
    const state = await store.seen(caller, false)
    if (state === 'ended') return { state: 'refused', reason: 'forbidden' }
    if (state !== 'active') return { state: 'refused', reason: 'mail_unavailable' }
    const token = randomBytes(32).toString('hex')
    const result = await store.mailOpen(caller, notice, digest(token))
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
            id: randomUUID(),
            to: to.data,
            subject: 'Crawl Foundry · ' + title,
            text: [title, body, '', words.stop, url].join('\r\n'),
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
    if (resultState === 'sent') return { state: 'sent' }
    if (resultState === 'failed' || resultState === 'exhausted')
      await noticeOperator(db, { kind: 'relay', link: caller.link, event: notice.event })
    return resultState === 'exhausted' ? { state: 'pending' } : refused
  }
  return {
    deliver,
    stopLabel: [messages.de.stop, messages.en.stop].join(' / '),
    stopped: [messages.de.stopped, messages.en.stopped].join(' / '),
    offered: async (caller: connectLinks.Caller) => !!account && store.mailReady(caller),
    resumeLabel: [messages.de.resume, messages.en.resume].join(' / '),
    resumed: [messages.de.resumed, messages.en.resumed].join(' / '),
    expired: [messages.de.expired, messages.en.expired].join(' / '),
    preference: async (token: string, resume: boolean) =>
      /^[0-9a-f]{64}$/.test(token) && store.mailPreference(digest(token), resume),
  }
}
