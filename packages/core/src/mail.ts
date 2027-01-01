import { hkdfSync, randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { lookup } from 'node:dns/promises'
import { BlockList, connect as tcp, isIP, type Socket } from 'node:net'
import { networkInterfaces } from 'node:os'
import { connect as secure } from 'node:tls'
import {
  MailMessage,
  MailSettingsInput,
  RemoveMailSettings,
  type MailCheckReason,
  type MailSetup,
  type MailFailure,
  type MailResult,
} from '@crawlfoundry/contracts/mail'
import { outboundPolicy } from '@crawlfoundry/contracts/network'
import { mail, type Database, type Principal, type Tx } from '@crawlfoundry/database'
import { detailedAlert } from './alert-mail.ts'
import { Fault } from './fault.ts'
import { openSealed, seal } from './sources.ts'

const { publicAddress } = outboundPolicy({ isIP, BlockList })
const passwordContext = Buffer.from('crawl-foundry/mail-password/v1')

// A separate key for the SMTP password. Derived from the application's connection key.
export function mailKey(connectionKey: Buffer) {
  return Buffer.from(hkdfSync('sha256', connectionKey, '', 'crawl-foundry/mail/v1', 32))
}

function session(actor: Principal) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return actor
}
export async function mailSettings(db: Database, actor: Principal) {
  return mail.settings(db, session(actor))
}
type Step = MailSetup['steps'][number]
const failureReason: Record<MailFailure, MailCheckReason> = {
  connection: 'connect',
  unavailable: 'connect',
  setup: 'dns',
  timeout: 'timeout',
  tls: 'tls',
  auth: 'auth',
  rejected: 'sender',
}
function steps(
  username: string | null | undefined,
  checkedAt: number | null,
  failure: MailCheckReason | null,
) {
  const entries: Step[] = []
  let reached = checkedAt !== null
  for (const id of ['server', 'login', 'sender'] as const) {
    const reason =
      failure &&
      (failure === 'auth' ? id === 'login' : failure === 'sender' ? id === 'sender' : id === 'server')
        ? failure
        : null
    const skip = id === 'login' && username === null
    entries.push({
      id,
      state: skip ? 'skipped' : reason ? 'failed' : reached ? 'done' : 'open',
      checkedAt: reached && !skip ? checkedAt : null,
      reason,
      copy: [],
    })
    if (reason) reached = false
  }
  return entries
}
export async function mailSetup(db: Database, actor: Principal): Promise<MailSetup> {
  const { settings, checkedAt } = await mail.setup(db, session(actor))
  const { test, username } = settings
  const entries = steps(
    settings.configured ? username : undefined,
    checkedAt ?? (test?.state === 'sent' ? test.finishedAt : null),
    null,
  )
  entries.push({
    id: 'attempt',
    copy: [],
    checkedAt: test?.finishedAt ?? null,
    state: test?.state === 'sent' ? 'done' : test?.state === 'failed' ? 'failed' : 'open',
    reason: test?.failure ? failureReason[test.failure] : null,
  })
  return { provider: 'mail', steps: entries }
}

const checks = new WeakMap<Database, number[]>()
async function candidate(db: Database, actor: Principal, key: Buffer, input: MailSettingsInput) {
  const current = await mailSettings(db, actor)
  if (current.version !== input.version) return 'conflict'
  const now = Date.now()
  const recent = (checks.get(db) ?? []).filter((at) => at > now - 60_000)
  if (recent.length >= 12) throw new Fault('rate_limited')
  checks.set(db, [...recent, now])
  if (input.username === null) return { ...input, password: null }
  if (input.password !== undefined) return { ...input, password: input.password }
  const stored = await mail.candidate(db, actor, input)
  if (stored === null) return 'password_required'
  try {
    return { ...input, password: String(openSealed(key, stored, passwordContext)) }
  } catch {
    return 'password_required'
  }
}
export async function checkMailSettings(
  db: Database,
  actor: Principal,
  key: Buffer,
  raw: unknown,
  options?: SmtpOptions,
): Promise<MailSetup> {
  const input = MailSettingsInput.parse(raw)
  const config = await candidate(db, actor, key, input)
  if (config === 'conflict') throw new Fault('conflict')
  if (config === 'password_required')
    throw new Fault('invalid_request', { fields: [{ path: 'password', issue: config }] })
  const failure = await checkSmtp(config, options)
  return {
    provider: 'mail',
    steps: [
      ...steps(input.username, Date.now(), failure),
      { id: 'attempt', state: 'open', checkedAt: null, reason: null, copy: [] },
    ],
  }
}
export async function saveMailSettings(
  db: Database,
  actor: Principal,
  key: Buffer,
  raw: unknown,
  options?: SmtpOptions,
): Promise<MailResult> {
  const input = MailSettingsInput.parse(raw)
  const config = await candidate(db, actor, key, input)
  if (typeof config === 'string') return { ok: false, issue: config }
  const failure = await checkSmtp(config, options)
  if (failure)
    throw new Fault('invalid_request', {
      fields: [
        {
          path: failure === 'auth' ? 'password' : failure === 'sender' ? 'sender' : 'host',
          issue: failure,
        },
      ],
    })
  const sealed = config.password === null ? null : seal(key, config.password, passwordContext)
  const { issue, settings } = await mail.save(db, session(actor), { ...input, sealed })
  return issue === 'ok' ? { ok: true, settings } : { ok: false, issue }
}
export async function removeMailSettings(
  db: Database,
  actor: Principal,
  raw: unknown,
): Promise<MailResult> {
  const input = RemoveMailSettings.parse(raw)
  const { issue, settings } = await mail.remove(db, session(actor), input.version)
  return issue === 'ok' ? { ok: true, settings } : { ok: false, issue }
}
const handoverPrefix = 'cf-handover-v1:'
const handoverContext = (address: string) => Buffer.from('crawl-foundry/handover/v1/' + address)

export function sealedBody(key: Buffer, to: string, text: string) {
  return handoverPrefix + seal(mailKey(key), text, handoverContext(to))
}

// Only the delivery worker needs the link while the invitation waits in the outbox.
export function handoverMail(
  key: Buffer,
  to: string,
  url: string,
  language: 'de' | 'en' = 'en',
): MailMessage {
  const text = [
    ...(language === 'de'
      ? [
          'Öffne den Link innerhalb von 24 Stunden und wähle den Kunden für die Website.',
          'Die bisherige Organisation bestätigt die Übergabe danach.',
        ]
      : [
          'Open the link within 24 hours and choose a client for the website.',
          'The current organization then confirms the transfer.',
        ]),
    '',
    url,
  ].join('\r\n')
  return {
    key: 'handover:' + randomBytes(16).toString('hex'),
    subject:
      language === 'de' ? 'Crawl Foundry · Website übernehmen' : 'Crawl Foundry · Receive a website',
    to,
    text: sealedBody(key, to, text),
  }
}

// The new owner learns that the current one confirmed. Nothing here is secret.
export function receivedMail(
  { email, locale }: { email: string; locale: 'de' | 'en' },
  about: { key: string; domain: string; source: string; target: string; url: string },
): MailMessage {
  const { domain, source, target, url } = about
  const [subject, ...lines] =
    locale === 'de'
      ? [
          `${domain} gehört jetzt zu ${target}`,
          `${source} hat die Übergabe bestätigt. ${domain} liegt jetzt mit den mitgegebenen Daten in ${target}.`,
          'Verbindungen und Zeitpläne richtest du neu ein. Es laufen noch keine Abrufe.',
          'Website öffnen:',
        ]
      : [
          `${domain} now belongs to ${target}`,
          `${source} confirmed the handover. ${domain} is now in ${target} with the data that came along.`,
          'Set up connections and schedules again. No requests are running yet.',
          'Open the website:',
        ]
  return {
    key: 'handover-received:' + about.key,
    subject: subject.slice(0, 200),
    to: email,
    text: [...lines, url].join('\r\n\r\n'),
  }
}

const testSubject = 'Crawl Foundry: Testmail / test email'
const testText = [
  'Diese Testmail bestätigt den E-Mail-Versand deiner Crawl-Foundry-Installation.',
  '',
  'This test email confirms that your Crawl Foundry installation can send email.',
].join('\r\n')
export async function sendTestMail(db: Database, actor: Principal): Promise<MailResult> {
  const queued = await mail.test(db, session(actor), testSubject, testText)
  if (!queued) return { ok: false, issue: 'not_configured' }
  if ('issue' in queued) throw new Fault('limit_reached')
  return { ok: true, settings: await mail.settings(db, actor) }
}

// Other modules call this inside their own transaction. Without a configured
// server it returns null and nothing is stored or sent.
export async function enqueueMail(tx: Tx, queue: Database['queue'] | null, message: MailMessage) {
  const queued = await mail.enqueue(tx, queue, MailMessage.parse(message))
  if (queued && 'issue' in queued) throw new Fault('limit_reached')
  return queued
}

// Comparison only. Never use the result as a delivery address.
export function mailLimitAddress(to: string) {
  const [local, domain] = to.trim().toLowerCase().split('@')
  const name = local!.split('+')[0]!
  return domain === 'gmail.com' || domain === 'googlemail.com'
    ? name.replaceAll('.', '') + '@gmail.com'
    : name + '@' + domain
}

export class MailError extends Error {
  readonly failure: MailFailure
  readonly uncertain: boolean
  constructor(failure: MailFailure, uncertain = false) {
    super(failure)
    this.failure = failure
    this.uncertain = uncertain
  }
}
export type SmtpConfig = {
  host: string
  port: number
  security: 'tls' | 'starttls'
  username: string | null
  password: string | null
  sender: string
}
// 7 MB becomes less than 9.6 MB with base64 and CRLF.
export const reportPdfBytes = 7_000_000
export type SmtpMessage = {
  unsubscribe?: string
  id: string
  to: string
  subject: string
  text: string
  html?: string | null
  senderName?: string | null
  replyTo?: string | null
  // The content is base64, as it travels.
  attachment?: {
    name: string
    type: string
    content: string
    bytes?: number | undefined
    read?: (position: number) => Promise<string | null>
  } | null
}
export type SmtpOptions = {
  // Tests and the local development stack resolve to a loopback relay.
  resolve?: (host: string) => Promise<string>
  // Plain SMTP is accepted only for a loopback relay.
  plaintext?: boolean
  receipt?: (id: string) => void
  reportTooLarge?: () => void | Promise<void>
  timeout?: number
}

// The operator chooses the server, yet it is reached like any other external
// provider: every resolved address must be public and not one of our own.
async function publicHost(host: string) {
  const own = new Set(
    Object.values(networkInterfaces()).flatMap((items) => items?.map((v) => v.address) ?? []),
  )
  const rows = await lookup(host, { all: true, order: 'ipv4first' }).catch(() => {
    throw new MailError('connection')
  })
  if (
    !rows[0] ||
    rows.length > 32 ||
    rows.some((row) => !publicAddress(row.address) || own.has(row.address))
  )
    throw new MailError('setup')
  return rows[0].address
}

const control = /\p{Cc}/u
function header(value: string) {
  if (control.test(value)) throw new MailError('setup')
  return value
}
function encodeWord(value: string) {
  header(value)
  return /^[\x20-\x7e]*$/.test(value)
    ? value
    : '=?UTF-8?B?' + Buffer.from(value, 'utf8').toString('base64') + '?='
}
const folded = (value: string) => value.match(/.{1,76}/g)?.join('\r\n') ?? ''
const base64 = (value: string) => folded(Buffer.from(value, 'utf8').toString('base64'))
function envelope(sender: string, m: SmtpMessage, now = Date.now()) {
  const domain = header(sender).split('@').pop() ?? 'localhost'
  const name = m.senderName?.replace(/["\\<>]/g, '').trim()
  const head = [
    'From: ' +
      (name ? (/^[\x20-\x7e]*$/.test(name) ? '"' + name + '"' : encodeWord(name)) + ' ' : '') +
      '<' +
      sender +
      '>',
    ...(m.replyTo ? ['Reply-To: <' + header(m.replyTo) + '>'] : []),
    ...(m.unsubscribe
      ? [
          'List-Unsubscribe: <' + header(m.unsubscribe) + '>',
          'List-Unsubscribe-Post: List-Unsubscribe=One-Click',
        ]
      : []),
    'To: <' + header(m.to) + '>',
    'Subject: ' + encodeWord(m.subject),
    'Date: ' + new Date(now).toUTCString(),
    'Message-ID: <' + header(m.id) + '@' + domain + '>',
    'MIME-Version: 1.0',
  ]
  const part = (type: string, value: string) => [
    'Content-Type: ' + type + '; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64(value),
  ]
  const multipart = (kind: 'alternative' | 'mixed', ...parts: string[][]) => {
    const boundary = 'cf-' + randomBytes(12).toString('hex')
    return [
      'Content-Type: multipart/' + kind + '; boundary="' + boundary + '"',
      '',
      ...parts.flatMap((lines) => ['--' + boundary, ...lines]),
      '--' + boundary + '--',
    ]
  }
  const plain = part('text/plain', m.text)
  const body = m.html ? multipart('alternative', plain, part('text/html', m.html)) : plain
  const { attachment: file } = m
  if (!file) return { start: [...head, ...body].join('\r\n'), end: '' }
  const attached = [
    'Content-Type: ' + header(file.type),
    'Content-Disposition: attachment; filename="' + header(file.name).replace(/["\\]/g, '') + '"',
    'Content-Transfer-Encoding: base64',
    '',
  ]
  const lines = [...head, ...multipart('mixed', body, attached)]
  return { start: lines.slice(0, -1).join('\r\n') + '\r\n', end: '\r\n' + lines.at(-1) }
}

export function composeMail(sender: string, m: SmtpMessage, now = Date.now()) {
  const { start, end } = envelope(sender, m, now)
  return start + (m.attachment ? folded(m.attachment.content.replace(/\s/g, '')) : '') + end
}

type FilePart = NonNullable<SmtpMessage['attachment']>
function exceedsLimit(file: FilePart, overhead: number, ehlo: string) {
  const bytes = file.bytes ?? Buffer.byteLength(file.content.replace(/\s/g, ''), 'base64')
  const chars = 4 * Math.ceil(bytes / 3)
  const size = overhead + chars + 2 * Math.max(0, Math.ceil(chars / 76) - 1)
  const limit = Number(/^SIZE[ \t]+(\d+)[ \t]*$/im.exec(ehlo)?.[1])
  return bytes > reportPdfBytes || (limit > 0 && size > limit)
}

// SQL returns 4096 complete MIME lines at a time. Await each write before reading more.
async function writeReport(socket: Socket, file: FilePart) {
  let part = file.content
  let sent = 0
  for (;;) {
    const raw = part.replace(/\s/g, '')
    const bytes = Buffer.byteLength(raw, 'base64')
    sent += bytes
    if (!bytes || (file.bytes !== undefined && sent > file.bytes)) throw new MailError('setup')
    await new Promise<void>((ok, fail) => {
      socket.write(folded(raw), (error) => (error ? fail(new MailError('connection')) : ok()))
    })
    if (file.bytes === undefined || sent === file.bytes) return
    const next = await file.read?.(sent + 1)
    if (!next) throw new MailError('rejected')
    socket.write('\r\n')
    part = next
  }
}

type Reply = { code: number; text: string }
function channel(socket: Socket) {
  let buffer = ''
  let lines: string[] = []
  const replies: Reply[] = []
  let waiting: ((reply: Reply | MailError) => void) | undefined
  let broken: MailError | undefined
  const deliver = (value: Reply | MailError) => {
    const next = waiting
    waiting = undefined
    if (next) next(value)
    else if (value instanceof MailError) broken ??= value
    else replies.push(value)
  }
  const onData = (chunk: Buffer) => {
    buffer += chunk.toString('latin1')
    if (buffer.length > 65536) return deliver(new MailError('unavailable'))
    let index
    while ((index = buffer.indexOf('\r\n')) >= 0) {
      const line = buffer.slice(0, index)
      buffer = buffer.slice(index + 2)
      lines.push(line)
      const match = /^(\d{3})([ -])/.exec(line)
      if (!match) return deliver(new MailError('unavailable'))
      if (match[2] === ' ') {
        deliver({ code: Number(match[1]), text: lines.map((l) => l.slice(4)).join('\n') })
        lines = []
      }
    }
  }
  const onError = () => deliver(new MailError('connection'))
  const onTimeout = () => {
    deliver(new MailError('timeout'))
    socket.destroy()
  }
  socket.on('data', onData)
  socket.on('error', onError)
  socket.on('close', onError)
  socket.on('timeout', onTimeout)
  return {
    reply(): Promise<Reply> {
      const ready = replies.shift()
      if (ready) return Promise.resolve(ready)
      if (broken) return Promise.reject(broken)
      return new Promise((ok, fail) => {
        waiting = (value) => (value instanceof MailError ? fail(value) : ok(value))
      })
    },
    async command(line: string, expected: number[], failure: MailFailure = 'unavailable') {
      socket.write(line + '\r\n')
      const reply = await this.reply()
      if (!expected.includes(reply.code))
        throw new MailError(reply.code >= 500 ? failure : 'unavailable')
      return reply
    },
    detach() {
      socket.off('data', onData)
      socket.off('error', onError)
      socket.off('close', onError)
      socket.off('timeout', onTimeout)
      if (buffer || replies.length || lines.length) throw new MailError('tls')
    },
  }
}
function opened(socket: Socket, event: 'connect' | 'secureConnect') {
  return new Promise<Socket>((ok, fail) => {
    socket.once(event, () => ok(socket))
    socket.once('error', () => fail(new MailError(event === 'connect' ? 'connection' : 'tls')))
    socket.once('timeout', () => fail(new MailError('timeout')))
  })
}

// Minimal SMTP submission. TLS is verified against the configured host name.
// The password only travels after TLS is established.
export async function sendSmtp(config: SmtpConfig, message: SmtpMessage, options: SmtpOptions = {}) {
  const tooLarge = await submission(config, message, options)
  if (tooLarge && options.reportTooLarge) {
    await options.reportTooLarge()
    await submission(config, { ...message, attachment: null }, options)
  }
}

export async function checkSmtp(
  config: SmtpConfig,
  options: SmtpOptions = {},
): Promise<MailCheckReason | null> {
  const phase = { resolved: false, uncertain: false }
  try {
    await submission(
      config,
      null,
      { ...options, timeout: Math.min(options.timeout ?? 10000, 10000) },
      phase,
    )
    return null
  } catch (error) {
    const failure = error instanceof MailError ? error.failure : 'setup'
    return phase.resolved || failure === 'timeout' ? failureReason[failure] : 'dns'
  }
}

async function submission(
  config: SmtpConfig,
  message: SmtpMessage | null,
  options: SmtpOptions,
  phase = { resolved: false, uncertain: false },
) {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new MailError('timeout'))
      controller.abort()
    }, options.timeout ?? 60000)
  })
  try {
    return await Promise.race([exchange(config, message, options, phase, controller.signal), deadline])
  } catch (error) {
    throw new MailError(error instanceof MailError ? error.failure : 'unavailable', phase.uncertain)
  } finally {
    clearTimeout(timer)
  }
}

async function submitData(
  socket: Socket,
  smtp: ReturnType<typeof channel>,
  sender: string,
  message: SmtpMessage,
  ehlo: string,
  options: SmtpOptions,
  phase: { uncertain: boolean },
) {
  let file = options.reportTooLarge && message.attachment
  let body = envelope(sender, message)
  if (file && exceedsLimit(file, Buffer.byteLength(body.start + body.end) + 2, ehlo)) {
    await options.reportTooLarge?.()
    file = null
    body = envelope(sender, { ...message, attachment: null })
  }
  await smtp.command('DATA', [354], 'rejected')
  if (file) {
    socket.write(body.start)
    await writeReport(socket, file)
  } else socket.write(body.end ? composeMail(sender, message) : body.start)
  // Only the terminating dot can leave acceptance uncertain.
  phase.uncertain = true
  socket.write((file ? body.end : '') + '\r\n.\r\n')
  const reply = await smtp.reply()
  if (reply.code === 250) return reply
  phase.uncertain = reply.code < 400 || reply.code >= 600
  if (
    file &&
    reply.code >= 500 &&
    reply.code < 600 &&
    (/^5\.[23]\.4\b/m.test(reply.text) ||
      (reply.code === 552 && !/^(?:5\.\d+\.\d+\b)|quota|mailbox full/i.test(reply.text)) ||
      /message (?:size|too (?:large|big))|size limit/i.test(reply.text))
  )
    return 'size'
  throw new MailError(reply.code >= 500 ? 'rejected' : 'unavailable')
}

async function exchange(
  config: SmtpConfig,
  message: SmtpMessage | null,
  options: SmtpOptions,
  phase: { resolved: boolean; uncertain: boolean },
  signal: AbortSignal,
) {
  const timeout = options.timeout ?? 30000
  const address = await (options.resolve ?? publicHost)(config.host)
  signal.throwIfAborted()
  const loopback = address === '127.0.0.1' || address === '::1'
  if (options.plaintext && !loopback) throw new MailError('setup')
  const tls = (socket: Socket) =>
    secure({
      socket,
      host: config.host,
      ...(isIP(config.host) ? {} : { servername: config.host }),
      rejectUnauthorized: true,
      minVersion: 'TLSv1.2',
    })
  phase.resolved = true
  let socket: Socket = tcp({ host: address, port: config.port, timeout, signal })
  try {
    await opened(socket, 'connect')
    if (!options.plaintext && config.security === 'tls') {
      socket = tls(socket)
      await opened(socket, 'secureConnect')
    }
    let smtp = channel(socket)
    const greeting = await smtp.reply()
    if (greeting.code !== 220) throw new MailError('unavailable')
    let ehlo = await smtp.command('EHLO localhost', [250])
    if (!options.plaintext && config.security === 'starttls') {
      if (!/^STARTTLS$/im.test(ehlo.text)) throw new MailError('tls')
      await smtp.command('STARTTLS', [220], 'tls')
      smtp.detach()
      socket = tls(socket)
      await opened(socket, 'secureConnect')
      smtp = channel(socket)
      ehlo = await smtp.command('EHLO localhost', [250])
    }
    if (config.username !== null && config.password !== null) {
      const methods = /^AUTH[ =](.*)$/im.exec(ehlo.text)?.[1]?.toUpperCase().split(/\s+/) ?? []
      if (methods.includes('PLAIN')) {
        const token = Buffer.from('\0' + config.username + '\0' + config.password).toString('base64')
        await smtp.command('AUTH PLAIN ' + token, [235], 'auth')
      } else if (methods.includes('LOGIN')) {
        await smtp.command('AUTH LOGIN', [334], 'auth')
        await smtp.command(Buffer.from(config.username).toString('base64'), [334], 'auth')
        await smtp.command(Buffer.from(config.password).toString('base64'), [235], 'auth')
      } else throw new MailError('auth')
    }
    await smtp.command('MAIL FROM:<' + header(config.sender) + '>', [250], 'rejected')
    if (!message) {
      socket.write('QUIT\r\n')
      return false
    }
    await smtp.command('RCPT TO:<' + header(message.to) + '>', [250, 251], 'rejected')
    const accepted = await submitData(socket, smtp, config.sender, message, ehlo.text, options, phase)
    if (accepted === 'size') return true
    // Keep only a recognized queue ID, never the SMTP response.
    const receipt = /\bqueued as ([a-z0-9_-]{1,100})(?:\s|$)/i.exec(accepted.text)?.[1]
    if (receipt) options.receipt?.(receipt)
    socket.write('QUIT\r\n')
    return false
  } catch (error) {
    throw error instanceof MailError ? error : new MailError('unavailable')
  } finally {
    socket.end()
    socket.destroy()
  }
}

// Leave enough time for pg-boss to record a retry before the job expires.
async function waitForNotice(db: Database, id: string, attempt: number) {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    await delay(1000)
    const result = await mail.noticeResult(db, id, attempt)
    if (result !== 'pending') return result ?? ('same' as const)
  }
  return mail.finish(db, id, attempt, 'timeout')
}

// One delivery attempt. Returns 'retry' when the queue should try again.
export async function deliverMail(
  db: Database,
  id: string,
  key: Buffer,
  options: SmtpOptions = {},
  send = sendSmtp,
) {
  const job = await mail.claim(db, id)
  if (!job) return 'same' as const
  if ('connect' in job) return waitForNotice(db, job.id, job.attempt)
  const { sealed, ...settings } = job.settings
  let outcome: 'sent' | MailFailure = 'sent'
  let tooLarge = false
  let uncertain = false
  try {
    const alert = job.alert && detailedAlert(job.alert)
    const password = sealed === null ? null : String(openSealed(key, sealed, passwordContext))
    await send(
      { ...settings, password },
      {
        id: job.id,
        to: job.to,
        subject: alert ? 'Crawl Foundry · ' + alert[0] : job.subject,
        text: alert
          ? alert[1]
          : job.text.startsWith(handoverPrefix)
            ? String(openSealed(key, job.text.slice(handoverPrefix.length), handoverContext(job.to)))
            : job.text,
        html: job.html,
        senderName: job.senderName ?? null,
        replyTo: job.replyTo ?? null,
        attachment:
          job.reportPdf && job.attachment
            ? { ...job.attachment, read: (pos) => mail.reportPart(db, job.id, job.attempt, pos) }
            : job.attachment,
      },
      job.reportPdf
        ? {
            ...options,
            reportTooLarge: async () => {
              if (!(await mail.reportLink(db, job.id, job.attempt))) throw new MailError('rejected')
              tooLarge = true
            },
          }
        : options,
    )
  } catch (error) {
    outcome = error instanceof MailError ? error.failure : 'setup'
    uncertain = error instanceof MailError && error.uncertain
  }
  if (job.reportPdf) return mail.finish(db, id, job.attempt, outcome, { tooLarge, uncertain })
  return mail.finish(db, id, job.attempt, uncertain ? 'uncertain' : outcome)
}
