import { hkdfSync, randomBytes } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { BlockList, connect as tcp, isIP, type Socket } from 'node:net'
import { networkInterfaces } from 'node:os'
import { connect as secure } from 'node:tls'
import {
  MailMessage,
  MailSettingsInput,
  RemoveMailSettings,
  type MailFailure,
  type MailResult,
} from '@crawlfoundry/contracts/mail'
import { outboundPolicy } from '@crawlfoundry/contracts/network'
import { mail, type Database, type Principal, type Tx } from '@crawlfoundry/database'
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
export async function saveMailSettings(
  db: Database,
  actor: Principal,
  key: Buffer,
  raw: unknown,
): Promise<MailResult> {
  const input = MailSettingsInput.parse(raw)
  const sealed =
    input.username !== null && input.password !== undefined
      ? seal(key, input.password, passwordContext)
      : null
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

// Only the delivery worker needs the link while the invitation waits in the outbox.
export function handoverMail(key: Buffer, to: string, url: string): MailMessage {
  const text = [
    'Öffne den Link innerhalb von 24 Stunden und wähle den Kunden für die Website.',
    'Die bisherige Organisation bestätigt die Übergabe danach.',
    '',
    'Open the link within 24 hours and choose a client for the website.',
    'The current organization then confirms the transfer.',
    '',
    url,
  ].join('\r\n')
  return {
    key: 'handover:' + randomBytes(16).toString('hex'),
    subject: 'Crawl Foundry · Website übernehmen / Receive a website',
    to,
    text: handoverPrefix + seal(mailKey(key), text, handoverContext(to)),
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
export async function enqueueMail(tx: Tx, queue: Database['queue'], message: MailMessage) {
  const queued = await mail.enqueue(tx, queue, MailMessage.parse(message))
  if (queued && 'issue' in queued) throw new Fault('limit_reached')
  return queued
}

export class MailError extends Error {
  readonly failure: MailFailure
  constructor(failure: MailFailure) {
    super(failure)
    this.failure = failure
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
export type SmtpMessage = {
  id: string
  to: string
  subject: string
  text: string
  html?: string | null
  senderName?: string | null
  replyTo?: string | null
  // The content is base64, as it travels.
  attachment?: { name: string; type: string; content: string } | null
}
export type SmtpOptions = {
  // Tests and the local development stack resolve to a loopback relay.
  resolve?: (host: string) => Promise<string>
  // Plain SMTP is accepted only for a loopback relay.
  plaintext?: boolean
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
export function composeMail(sender: string, m: SmtpMessage, now = Date.now()) {
  const domain = header(sender).split('@').pop() ?? 'localhost'
  const name = m.senderName?.replace(/["\\<>]/g, '').trim()
  const head = [
    'From: ' +
      (name ? (/^[\x20-\x7e]*$/.test(name) ? '"' + name + '"' : encodeWord(name)) + ' ' : '') +
      '<' +
      sender +
      '>',
    ...(m.replyTo ? ['Reply-To: <' + header(m.replyTo) + '>'] : []),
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
  if (!file) return [...head, ...body].join('\r\n')
  const attached = [
    'Content-Type: ' + header(file.type),
    'Content-Disposition: attachment; filename="' + header(file.name).replace(/["\\]/g, '') + '"',
    'Content-Transfer-Encoding: base64',
    '',
    folded(file.content.replace(/\s/g, '')),
  ]
  return [...head, ...multipart('mixed', body, attached)].join('\r\n')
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
      if (buffer || replies.length) throw new MailError('tls')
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
  const timeout = options.timeout ?? 30000
  const address = await (options.resolve ?? publicHost)(config.host)
  const loopback = address === '127.0.0.1' || address === '::1'
  if (options.plaintext && !loopback) throw new MailError('setup')
  const tls = (socket?: Socket) =>
    secure({
      ...(socket ? { socket } : { host: address, port: config.port }),
      ...(isIP(config.host) ? {} : { servername: config.host }),
      rejectUnauthorized: true,
      minVersion: 'TLSv1.2',
      timeout,
    })
  let socket = await opened(
    options.plaintext || config.security === 'starttls'
      ? tcp({ host: address, port: config.port, timeout })
      : tls(),
    options.plaintext || config.security === 'starttls' ? 'connect' : 'secureConnect',
  )
  const overall = setTimeout(() => socket.destroy(), timeout * 2)
  try {
    let smtp = channel(socket)
    const greeting = await smtp.reply()
    if (greeting.code !== 220) throw new MailError('unavailable')
    let ehlo = await smtp.command('EHLO localhost', [250])
    if (!options.plaintext && config.security === 'starttls') {
      if (!/^STARTTLS$/im.test(ehlo.text)) throw new MailError('tls')
      await smtp.command('STARTTLS', [220], 'tls')
      smtp.detach()
      socket = await opened(tls(socket), 'secureConnect')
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
    await smtp.command('RCPT TO:<' + header(message.to) + '>', [250, 251], 'rejected')
    await smtp.command('DATA', [354], 'rejected')
    // Base64 bodies never start a line with a dot, so no dot stuffing is needed.
    await smtp.command(composeMail(config.sender, message) + '\r\n.', [250], 'rejected')
    socket.write('QUIT\r\n')
  } catch (error) {
    throw error instanceof MailError ? error : new MailError('unavailable')
  } finally {
    clearTimeout(overall)
    socket.end()
    socket.destroy()
  }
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
  const { sealed, ...settings } = job.settings
  let outcome: 'sent' | MailFailure = 'sent'
  try {
    const password = sealed === null ? null : String(openSealed(key, sealed, passwordContext))
    await send(
      { ...settings, password },
      {
        id: job.id,
        to: job.to,
        subject: job.subject,
        text: job.text.startsWith(handoverPrefix)
          ? String(openSealed(key, job.text.slice(handoverPrefix.length), handoverContext(job.to)))
          : job.text,
        html: job.html,
        senderName: job.senderName ?? null,
        replyTo: job.replyTo ?? null,
        attachment: job.attachment,
      },
      options,
    )
  } catch (error) {
    outcome = error instanceof MailError ? error.failure : 'setup'
  }
  return mail.finish(db, id, job.attempt, outcome)
}
