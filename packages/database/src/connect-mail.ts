import { sql, type SQL } from 'drizzle-orm'
import type { z } from 'zod'
import type {
  ConnectMail,
  ConnectMailReply,
  ReportConsent,
  ReportReceipt,
  ConnectMailSend,
  ConnectMailSendReply,
} from '@crawlfoundry/contracts/connect-link'
import type { Caller } from './connect-links.ts'
import type { Database } from './connection.ts'

type Claim = {
  state: 'sending'
  warn: boolean
  removal?: string
  question?: string
  origin?: string
  created?: number
}
type Feedback = 'unblock' | 'recipient' | 'bounced' | 'complained' | 'suppressed' | 'sent' | 'delivered'

export function relay(db: Database) {
  async function call<T>(query: SQL) {
    const { rows } = await db.entry((tx) => tx.execute(sql`SELECT ${query} AS value`))
    return rows[0]?.value as T
  }
  const signer = (c: Caller) => sql`${c.link}::uuid,${c.installation}::uuid,${c.key}::text`
  const by = (c: Caller) => sql`${signer(c)},${c.epoch}::uuid`
  return {
    probe: (c: Caller, origin: string) =>
      call<{ valid: boolean; at?: number } | null>(sql`billing.mail_origin_probe(${by(c)},${origin})`),
    verify: (c: Caller, origin: string, at: number, verified: boolean) =>
      call<boolean>(sql`billing.mail_origin_verify(${by(c)},${origin},${at}::bigint,${verified})`),
    accepted: (c: Caller, event: string) =>
      call<boolean>(sql`coalesce(billing.mail_invite_accepted(${by(c)},${event}::uuid),false)`),
    answer: (mac: string, link: string, event: string) =>
      call<boolean>(sql`billing.mail_link_answer(${mac},${link}::uuid,${event}::uuid)`),
    receipt: (c: Caller, event: string) =>
      call<z.infer<typeof ReportReceipt> | null>(sql`billing.report_receipt(${by(c)},${event}::uuid)`),
    consent: (c: Caller, mac: string, scope: string, recipient: string) =>
      call<z.infer<typeof ReportConsent> | null>(
        sql`billing.report_consent_state(${by(c)},${mac},${scope},${recipient})`,
      ),
    preview: (id: string) =>
      call<{ domain: string; origin: string } | null>(sql`billing.removal_preview(${id}::uuid)`),
    stop: (id: string, alerts: boolean) =>
      call<'alerts' | 'reports' | null>(sql`billing.stop_subscription(${id}::uuid,${alerts})`),
    decide: (scope: string, event: string) =>
      call<boolean>(sql`billing.answer_report(${scope},${event}::uuid)`),
    kinds: (c: Caller) => call<unknown>(sql`billing.connect_mail_kinds(${by(c)})`),
    offer: (c: Caller) =>
      call<{ templates: boolean; recipient: string | null }>(sql`billing.connect_mail_offer(${by(c)})`),
    blocked: (mac: string) => call<boolean>(sql`billing.connect_mail_blocked(${mac})`),
    notice: (c: Caller, n: ConnectMail, tokenHash: string, expected: string, mac: string) =>
      call<ConnectMailReply | (Claim & { recipient: string })>(
        sql`billing.connect_notice_open(${by(c)},${n.event}::uuid,${n.template}::integer,
          ${n.language},${tokenHash},${expected},${mac})`,
      ),
    open: (
      c: Caller,
      event: string,
      template: ConnectMailSend['template'],
      mac: string | null,
      retry: string | null,
      scope?: string,
      hash?: string,
      group?: { team: string; recipient?: string },
      domain?: string,
    ) =>
      call<ConnectMailSendReply | Claim | { state: 'checking' }>(
        sql`billing.mail_delivery_open(${by(c)},${event}::uuid,${template},${mac},${retry},${scope ?? null},${hash ?? null},${group?.team ?? null},${group?.recipient ?? null},${domain ?? null})`,
      ),
    finish: (c: Caller, event: string, accepted: boolean | null, retry: string | null) =>
      call<ConnectMailSendReply | { state: 'sent'; warn: true }>(
        sql`billing.connect_send_finish(${signer(c)},${event}::uuid,${accepted},${retry})`,
      ),
    feedback: (
      mac: string,
      kind: Feedback,
      hook: string | null,
      dispatch: string | null,
      receipt: string | null,
    ) =>
      call<boolean | { link: string; event: string }>(
        sql`billing.connect_mail_feedback(${mac},${kind},${hook},${dispatch},${receipt}::uuid)`,
      ),
  }
}
