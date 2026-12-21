import { MailAddress } from '@crawlfoundry/contracts/mail'
import {
  SupportReport,
  type SupportKind,
  type SupportProblem,
  type SupportResult,
  type SupportStatus,
} from '@crawlfoundry/contracts/support'
import { account, mail as mailbox, type Database, type Principal, type Tx } from '@crawlfoundry/database'
import { resolveScope } from './access.ts'
import { digest } from './digest.ts'
import { Fault } from './fault.ts'
import { enqueueMail } from './mail.ts'

// The configured support address wins, otherwise the operator of the installation.
// Without a recipient or a mail server no report is accepted here. Without a mail
// server the status names the address, and the person writes from their own mail program.
// version: the release of the installation, for the operator to match the logs.
export type SupportOptions = {
  recipient?: string | undefined
  origin: string
  version?: string
  now?: () => number
}
// Reports per person and clock hour. Each slot is an outbox key, so the limit
// holds across processes and a repeated slot never creates a second message.
export const supportLimit = 10
const hour = 3_600_000

export function supportRecipient(value: string | undefined) {
  if (value === undefined || value === '') return undefined
  const parsed = MailAddress.safeParse(value)
  if (!parsed.success) throw new Error('Invalid support address')
  return parsed.data
}

const kinds: Record<SupportKind, string> = {
  bug: 'Bug melden / Bug report',
  help: 'Hilfe anfordern / Help request',
}
const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  )

type Facts = {
  kind: SupportKind
  message: string
  page: string
  origin: string
  name: string
  email: string
  organization: string | undefined
  workspace: string | undefined
  at: number
  version?: string | undefined
  problems?: SupportProblem[] | undefined
}
// Only what the operator needs to answer. No session, key, cookie or token.
export function supportMail({
  kind,
  message,
  page,
  origin,
  name,
  email,
  organization,
  workspace,
  at,
  version,
  problems = [],
}: Facts) {
  const rows: [string, string][] = [
    ['Art / Type', kinds[kind]],
    ['Konto / Account', name + ' <' + email + '>'],
    ['Organisation / Organization', organization ?? '–'],
    ['Workspace', workspace ?? '–'],
    ['Seite / Page', page],
    ['Instanz / Instance', origin],
    ['Version', version ?? '–'],
    ['Zeitpunkt / Time', new Date(at).toISOString() + ' (UTC)'],
    // Request IDs find the log lines of the refusals the person met just before.
    ...problems.map((problem, index): [string, string] => [
      'Problem ' + (index + 1),
      [
        problem.code,
        problem.reference ?? '–',
        new Date(problem.at).toISOString() + ' (UTC)',
        problem.page,
      ].join(' · '),
    ]),
  ]
  const summary = message.replace(/\s+/g, ' ').slice(0, 80)
  return {
    subject: ('Crawl Foundry · ' + (kind === 'bug' ? 'Bug' : 'Hilfe / Help') + ' · ' + summary).slice(
      0,
      200,
    ),
    text: [
      'Crawl Foundry · Problem melden / Problem report',
      '',
      ...rows.map(([label, value]) => label + ': ' + value),
      '',
      'Beschreibung / Description:',
      message,
    ].join('\r\n'),
    html: [
      '<h2>Crawl Foundry · Problem melden / Problem report</h2>',
      '<table><tbody>',
      ...rows.map(
        ([label, value]) => '<tr><th>' + escape(label) + '</th><td>' + escape(value) + '</td></tr>',
      ),
      '</tbody></table>',
      '<h3>Beschreibung / Description</h3>',
      '<pre>' + escape(message) + '</pre>',
    ].join('\n'),
  }
}

async function recipient(tx: Tx, configured: string | undefined) {
  const found = await mailbox.supportRecipient(tx)
  const operator = MailAddress.safeParse(found.operator)
  return { to: configured ?? (operator.success ? operator.data : undefined), mail: found.mail }
}
export async function supportStatus(
  db: Database,
  actor: Principal,
  configured?: string,
): Promise<SupportStatus> {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const { to, mail } = await db.read(actor, (tx) => recipient(tx, configured))
  if (mail && to) return { available: true }
  return to ? { available: false, contact: to } : { available: false }
}

export async function reportProblem(
  db: Database,
  actor: Principal,
  raw: unknown,
  options: SupportOptions,
): Promise<SupportResult> {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  const input = SupportReport.parse(raw)
  const at = (options.now ?? Date.now)()
  return db.write(actor, async (tx, queue) => {
    const { to, mail: ready } = await recipient(tx, options.recipient)
    if (!to || !ready) return { ok: false, issue: 'not_configured' } as const
    const person = await account.read(tx)
    // The organization always follows from the workspace the person may read.
    const scope = input.workspaceId ? await resolveScope(tx, input.workspaceId, 'read') : undefined
    const mail = supportMail({
      kind: input.kind,
      message: input.message,
      page: input.page,
      origin: options.origin,
      name: person.name,
      email: person.email,
      organization: scope?.organization,
      workspace: scope?.domain,
      at,
      version: options.version,
      problems: input.problems,
    })
    const reply = MailAddress.safeParse(person.email)
    const prefix = 'support:' + digest(actor.subject).slice(0, 32) + ':' + Math.floor(at / hour) + ':'
    for (let slot = 1; slot <= supportLimit; slot++) {
      const queued = await enqueueMail(tx, queue, {
        key: prefix + slot,
        to,
        ...mail,
        ...(reply.success ? { replyTo: reply.data } : {}),
      })
      // Without a configured mail server nothing is stored or sent.
      if (!queued) return { ok: false, issue: 'not_configured' } as const
      if ('id' in queued && queued.created) return { ok: true } as const
    }
    throw new Fault('rate_limited', { retryAfter: Math.ceil((hour - (at % hour)) / 1000) })
  })
}
