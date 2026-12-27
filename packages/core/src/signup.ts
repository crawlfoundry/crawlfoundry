import { createHmac, randomBytes, randomInt } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { z } from 'zod'
import type {
  InvitedSignup,
  RegistrationSetting,
  SignupConfirm,
  SignupInput,
  SignupStarted,
} from '@crawlfoundry/contracts/signup'
import type { Language, RegistrationLinks } from '@crawlfoundry/contracts/session'
import { signup as records, type Database, type Principal, type Tx } from '@crawlfoundry/database'
import { digest } from './access.ts'
import { Fault } from './fault.ts'
import { enqueueMail } from './mail.ts'
import { link, personMail } from './person-mail.ts'

// The address of a visitor is only ever stored as a hash that changes daily.
// IPv6 counts per /64, because one household owns the whole network.
export function visitorKey(key: Buffer, ip: string, now = Date.now()) {
  const plain = ip.toLowerCase().replace(/^::ffff:(?=\d+\.)/, '')
  const net = plain.includes(':') ? expand(plain).slice(0, 4).join(':') : plain
  return createHmac('sha256', key)
    .update(`visitor:${Math.floor(now / 86400000)}:${net}`)
    .digest('hex')
}
function expand(ip: string) {
  const [head = '', tail] = ip.split('%')[0]!.split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const middle =
    tail === undefined ? [] : Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0')
  return [...left, ...middle, ...right].map((part) => (parseInt(part, 16) || 0).toString(16))
}
export const addressKey = (key: Buffer, email: string) =>
  createHmac('sha256', key)
    .update('address:' + email.toLowerCase())
    .digest('hex')

// named: our own proxy tells visitors apart. Without it everybody may share the address
// of one proxy, and a limit on that address would lock out the whole installation.
export function signupService(db: Database, key: Buffer, origin: string, named = false) {
  async function limit(area: records.AttemptArea, subject: string) {
    if (area === 'setup_ip' && !named) return
    // Callers pass the plain address of a visitor, the database only ever sees its hash.
    const counted = area.endsWith('_ip') ? visitorKey(key, subject) : subject
    const retryAfter = await records.count(db, area, counted)
    if (retryAfter > 0) throw new Fault('rate_limited', { retryAfter })
  }
  // Every answer to an address question takes the same time and looks the same.
  async function even<T>(run: () => Promise<T>) {
    const [settled] = await Promise.allSettled([run(), delay(500)])
    if (settled.status === 'rejected') throw settled.reason
    return settled.value
  }
  const secrets = () => ({
    ticket: randomBytes(32).toString('base64url'),
    code: String(randomInt(0, 1_000_000)).padStart(6, '0'),
  })
  // The code alone would be guessable from the database, the ticket is not in it.
  const codeHash = (ticket: string, code: string) => digest(ticket + ':' + code)
  async function sendCode(
    tx: Tx,
    email: string,
    known: boolean,
    code: string,
    ticket: string,
    language: Language,
  ) {
    const queued = await enqueueMail(tx, db.queue, {
      key: 'signup:' + codeHash(ticket, code),
      to: email,
      ...(await personMail(
        tx,
        email,
        known ? 'known' : 'code',
        known ? new URL('/', origin).href : code,
        language,
      )),
    })
    if (!queued) throw new Fault('mail_unavailable')
  }
  async function mailLimits(visitor: string, email: string) {
    await limit('mail_ip', visitor)
    const subject = addressKey(key, email)
    await limit('mail_minute', subject)
    await limit('mail_day', subject)
  }
  return {
    limit,
    registration: () => db.entry((tx) => records.registration(tx)),
    // The route has verified the ALTCHA proof before.
    start: (
      body: z.infer<typeof SignupInput>,
      visitor: string,
      hash: (password: string) => Promise<string>,
      fallback: Language = 'en',
    ) =>
      even(async (): Promise<z.infer<typeof SignupStarted>> => {
        const way = await db.entry((tx) => records.registration(tx))
        if (way === 'closed') throw new Fault('not_found')
        await limit('signup_ip', visitor)
        if (way === 'code') await mailLimits(visitor, body.email)
        // Always, so a known address does not answer faster.
        const passwordHash = await hash(body.password)
        const { ticket, code } = secrets()
        return db.entry(async (tx) => {
          const made = await records.request(
            tx,
            body.email,
            passwordHash,
            digest(ticket),
            codeHash(ticket, code),
          )
          if ('error' in made) throw new Fault(made.error)
          if (made.step === 'code')
            await sendCode(tx, body.email, made.known, code, ticket, body.language ?? fallback)
          const state = await records.state(tx, digest(ticket))
          if (!state) throw new Fault('unavailable')
          return { ...state, ticket }
        })
      }),
    links: () => db.entry((tx) => records.links(tx)),
    mailReady: () => db.entry((tx) => records.mailReady(tx)),
    invitationWay: () => db.entry((tx) => records.invitationWay(tx)),
    // The invitation stands in for the puzzle. Only its own address gets a code.
    invited: (
      { token, name, password, language }: z.infer<typeof InvitedSignup>,
      visitor: string,
      hash: (password: string) => Promise<string>,
      fallback: Language = 'en',
    ) =>
      even(async (): Promise<z.infer<typeof SignupStarted>> => {
        await limit('code_ip', visitor)
        const email = await db.entry((tx) => records.invitedAddress(tx, digest(token)))
        if (!email) throw new Fault('not_found')
        await mailLimits(visitor, email)
        const passwordHash = await hash(password)
        const { ticket, code } = secrets()
        return db.entry(async (tx) => {
          const made = await records.requestInvited(
            tx,
            { invitation: digest(token), name, passwordHash },
            digest(ticket),
            codeHash(ticket, code),
          )
          if ('error' in made) throw new Fault(made.error)
          await sendCode(tx, made.email, made.known, code, ticket, language ?? fallback)
          const state = await records.state(tx, digest(ticket))
          if (!state) throw new Fault('unavailable')
          return { ...state, ticket }
        })
      }),
    async state(ticket: string) {
      const state = await db.entry((tx) => records.state(tx, digest(ticket)))
      if (!state) throw new Fault('not_found')
      return state
    },
    renew: (ticket: string, visitor: string, language: Language = 'en') =>
      even(async () => {
        const open = await db.entry((tx) => records.state(tx, digest(ticket)))
        if (open?.step !== 'code') throw new Fault('not_found')
        await mailLimits(visitor, open.email)
        const { code } = secrets()
        return db.entry(async (tx) => {
          const made = await records.renew(tx, digest(ticket), codeHash(ticket, code))
          if ('error' in made) throw new Fault(made.error)
          await sendCode(tx, made.email, made.known, code, ticket, language)
          const state = await records.state(tx, digest(ticket))
          if (!state) throw new Fault('not_found')
          return state
        })
      }),
    // wrong and spent are answers, not faults, so the counted attempt commits.
    confirm: ({ ticket, code }: z.infer<typeof SignupConfirm>, visitor: string) =>
      even(async () => {
        await limit('code_ip', visitor)
        return db.entry((tx) => records.confirm(tx, digest(ticket), codeHash(ticket, code)))
      }),
    forgot: (email: string, visitor: string, language: Language = 'en') =>
      even(async () => {
        await mailLimits(visitor, email)
        const token = randomBytes(32).toString('base64url')
        await db.entry(async (tx) => {
          const to = await records.requestReset(tx, email, digest(token))
          if (!to) return
          await enqueueMail(tx, db.queue, {
            key: 'password-reset:' + digest(token),
            to,
            ...(await personMail(tx, to, 'reset', link(origin, '/reset', token), language)),
          })
        })
        return { accepted: true as const }
      }),
    // Around the password check. Unknown addresses count the same way.
    async guardLogin<T>(email: string, visitor: string, run: () => Promise<T>) {
      const subject = digest(addressKey(key, email) + ':' + visitor)
      if (named) await limit('login_ip', visitor)
      await limit('login', subject)
      const result = await run()
      await records.forget(db, subject)
      return result
    },
    requests: async (actor: Principal) => {
      const list = await db.read(session(actor), (tx) => records.requests(tx))
      if (!list) throw new Fault('forbidden')
      return list
    },
    setRegistration: (actor: Principal, setting: RegistrationSetting) =>
      db.write(session(actor), async (tx) => {
        await records.setRegistration(tx, setting)
        const list = await records.requests(tx)
        if (!list) throw new Fault('forbidden')
        return list
      }),
    setLinks: (actor: Principal, links: RegistrationLinks) =>
      db.write(session(actor), async (tx) => {
        await records.setLinks(tx, links)
        const list = await records.requests(tx)
        if (!list) throw new Fault('forbidden')
        return list
      }),
    decide: (actor: Principal, id: string, approve: boolean) =>
      db.write(session(actor), async (tx) => {
        const done = await records.decide(tx, id, approve)
        if ('error' in done) throw new Fault(done.error)
        const list = await records.requests(tx)
        if (!list) throw new Fault('forbidden')
        return list
      }),
  }
}
function session(actor: Principal) {
  if (actor.kind !== 'session') throw new Fault('forbidden')
  return actor
}
