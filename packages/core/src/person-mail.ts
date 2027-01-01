import type { Language } from '@crawlfoundry/contracts/session'
import {
  ConnectMailSend,
  LinkTemplate,
  type ConnectMailTemplate,
} from '@crawlfoundry/contracts/connect-link'
import { groupResetCode, MailMessage } from '@crawlfoundry/contracts/mail'
import { installation, mail, type Database, type Tx } from '@crawlfoundry/database'
import { Fault } from './fault.ts'
import { digest } from './digest.ts'
import { appPaths, appUrl } from './addresses.ts'
import { enqueueMail, sealedBody } from './mail.ts'
import { providerKey } from './provider-profile.ts'
import { openSealed, seal } from './sources.ts'

// The token stays in the fragment, so no server or proxy log ever holds it.
export const link = (origin: string, path: string, token: string) =>
  new URL(path + '#' + token, origin).href

export const personMessages = {
  de: {
    reset: [
      'Neues Passwort',
      'Gib den Code innerhalb von 24 Stunden ein. Danach bist du überall abgemeldet. Hast du keinen Code angefordert, ignoriere diese E-Mail.',
    ],
    invite: [
      'Einladung',
      'Du wurdest eingeladen, bei {organization} mitzuarbeiten. Der Link gilt sieben Tage.',
    ],
    resetAsked: [
      'Neues Passwort anfordern',
      'Der Betreiber bittet dich, dein Passwort zu ändern. Wähle bei der Anmeldung „Passwort vergessen?“ und fordere deinen Code an.',
    ],
    address: [
      'E-Mail-Adresse bestätigen',
      'Bestätige deine neue Adresse in deinem Konto mit diesem Code innerhalb von 15 Minuten. Hast du nichts geändert, ignoriere diese E-Mail.',
    ],
    taken: [
      'Deine E-Mail-Adresse',
      'Jemand wollte diese Adresse für ein Konto eintragen. Sie gehört schon zu deinem Konto. Es hat sich nichts geändert.',
    ],
    changed: [
      'E-Mail-Adresse geändert',
      'Diese Adresse gehört nicht mehr zu deinem Konto. Warst du das nicht, wende dich an den Betreiber dieser Installation.',
    ],
    known: [
      'Du hast schon ein Konto',
      'Jemand wollte sich mit deiner Adresse registrieren. Es hat sich nichts geändert. Warst du das, melde dich an oder fordere ein neues Passwort an.',
    ],
    code: [
      'Dein Code',
      'Gib diesen Code innerhalb von 15 Minuten bei der Registrierung ein. Gib ihn an niemanden weiter. Hast du dich nicht registriert, ignoriere diese E-Mail.',
    ],
  },
  en: {
    reset: [
      'New password',
      'Enter the code within 24 hours. You will be signed out on all devices. If you did not ask for a code, ignore this email.',
    ],
    invite: [
      'Invitation',
      'You have been invited to work with {organization}. The link is valid for seven days.',
    ],
    resetAsked: [
      'Request a new password',
      'The operator asks you to change your password. Choose “Forgot password?” at sign-in to request a code.',
    ],
    address: [
      'Confirm your address',
      'Enter this code in your account within 15 minutes to confirm your new address. If you did not request this change, ignore this email.',
    ],
    taken: [
      'Your email address',
      'Someone tried to use this address for an account. It already belongs to yours. Nothing has changed.',
    ],
    changed: [
      'Address changed',
      'This address no longer belongs to your account. If you did not make this change, contact the operator of this installation.',
    ],
    known: [
      'You already have an account',
      'Someone tried to sign up with your address. Nothing has changed. If it was you, sign in or request a new password.',
    ],
    code: [
      'Your code',
      'Enter this code within 15 minutes where you are signing up. Do not share it. If you did not sign up, ignore this email.',
    ],
  },
} as const

async function invitationMail(
  tx: Tx,
  key: Buffer,
  email: string,
  url: string,
  fallback: Language,
  organization: string,
) {
  const language = (await installation.mailLanguage(tx, email)) ?? fallback
  const [title, body] = personMessages[language].invite
  const text = body.replace('{organization}', () => organization) + '\r\n\r\n' + url
  return { subject: 'Crawl Foundry: ' + title, text: sealedBody(key, email, text) }
}

const context = (template: string, to: string) =>
  Buffer.from('crawl-foundry/person-mail/v1/' + template + '/' + to)

export function reportSubject(language: 'de' | 'en', domain: string) {
  return 'Crawl Foundry · ' + (language === 'de' ? 'Neuer Bericht für ' : 'New report for ') + domain
}

export function openPersonMail(key: Buffer, { body, alert, ...fields }: mail.Person) {
  if (alert) return ConnectMailSend.parse({ action: 'mail-send', ...fields, ...alert })
  if (LinkTemplate.safeParse(fields.template).success) {
    const data = openSealed(key, body, context(fields.template, fields.to))
    if (!data || typeof data !== 'object') throw new Fault('mail_unavailable')
    return ConnectMailSend.parse({ ...data, action: 'mail-send', ...fields })
  }
  const code = body ? openSealed(key, body, context(fields.template, fields.to)) : undefined
  return ConnectMailSend.parse({ action: 'mail-send', ...fields, ...(body && { code }) })
}

type LinkRequest = {
  to: string
  language: Language
  origin: string
  key: string
} & ({ template: 'invite' | 'handover'; token: string } | { template: 'received' })

export function linkRoute(tx: Tx, kind: LinkRequest['template'], origin?: string) {
  return origin ? mail.linkRoute(tx, kind, digest(origin)) : null
}

export function queueLink(tx: Tx, queue: Database['queue'], key: Buffer, request: LinkRequest) {
  const { template, to, language, origin } = request
  const payload = {
    originHash: digest(origin),
    ...('token' in request && { token: request.token }),
  }
  const text = seal(providerKey(key), payload, context(template, to))
  const id = 'token' in request ? request.key + ':' + digest(request.token) : request.key
  const message = MailMessage.parse({ key: id, to, subject: 'Crawl Foundry', text })
  return mail.enqueuePerson(tx, queue, message, template, language, 'connect')
}

export async function queueInvitation(
  tx: Tx,
  queue: Database['queue'],
  key: Buffer,
  request: Omit<LinkRequest, 'template'> & { token: string; name: string },
) {
  const { to, origin, token, name } = request
  const via = await linkRoute(tx, 'invite', origin)
  if (via === 'smtp')
    return enqueueMail(tx, queue, {
      key: request.key,
      to,
      ...(await invitationMail(
        tx,
        key,
        to,
        appUrl(origin, appPaths.invitation(token)),
        request.language,
        name,
      )),
    })
  if (via !== 'connect') throw new Fault('mail_unavailable')
  const language = (await installation.mailLanguage(tx, to)) ?? request.language
  const queued = await queueLink(tx, queue, key, { ...request, template: 'invite', language })
  if (queued && 'issue' in queued) throw new Fault('limit_reached')
  return queued
}

type Delivery = {
  key: string
  to: string
  language: Language
  preference?: string
} & (
  | { template: 'code' | 'reset' | 'address'; code: string }
  | { template: Exclude<ConnectMailTemplate, 'code' | 'reset' | 'address' | 'test'> }
)

export async function queuePerson(
  tx: Tx,
  queue: Database['queue'],
  key: Buffer | undefined,
  request: Delivery,
) {
  const { template, to } = request
  const via = await mail.route(tx, template)
  if (!via) return null
  const language = (await installation.mailLanguage(tx, request.preference ?? to)) ?? request.language
  const [title, body] = personMessages[language][template]
  let text: string = body
  if ('code' in request) {
    if (!key) throw new Fault('mail_unavailable')
    const display = template === 'reset' ? groupResetCode(request.code) : request.code
    text =
      via === 'connect'
        ? seal(providerKey(key), request.code, context(template, to))
        : sealedBody(key, to, title + ' ' + display + '\r\n\r\n' + body)
  }
  const message = MailMessage.parse({ key: request.key, to, subject: 'Crawl Foundry: ' + title, text })
  return mail.enqueuePerson(tx, queue, message, template, language, via)
}
