import type { Language } from '@crawlfoundry/contracts/session'
import { installation, type Tx } from '@crawlfoundry/database'

// The token stays in the fragment, so no server or proxy log ever holds it.
export const link = (origin: string, path: string, token: string) =>
  new URL(path + '#' + token, origin).href

const messages = {
  de: {
    reset: [
      'Neues Passwort',
      'Öffne den Link innerhalb einer Stunde. Danach bist du auf allen Geräten abgemeldet. Hast du kein neues Passwort angefordert, ignoriere diese E-Mail.',
    ],
    invite: [
      'Einladung',
      'Du wurdest eingeladen, bei {organization} mitzuarbeiten. Der Link gilt sieben Tage.',
    ],
    confirm: [
      'E-Mail-Adresse bestätigen',
      'Bestätige deine neue Adresse innerhalb einer Stunde. Hast du nichts geändert, ignoriere diese E-Mail.',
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
      'Open the link within one hour. You will then be signed out on all devices. If you did not request a new password, ignore this email.',
    ],
    invite: [
      'Invitation',
      'You have been invited to work with {organization}. The link is valid for seven days.',
    ],
    confirm: [
      'Confirm your address',
      'Confirm your new email address within one hour. If you did not request this change, ignore this email.',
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

export async function personMail(
  tx: Tx,
  email: string,
  kind: keyof typeof messages.en,
  value?: string,
  fallback: Language = 'en',
  organization = '',
) {
  const language = (await installation.mailLanguage(tx, email)) ?? fallback
  const [title, body] = messages[language][kind]
  const subject = 'Crawl Foundry: ' + (kind === 'code' ? value : title)
  const text = [
    kind === 'code' ? title + ' ' + value : undefined,
    body.replace('{organization}', () => organization),
    kind === 'code' ? undefined : value,
  ]
    .filter(Boolean)
    .join('\r\n\r\n')
  return { subject, text }
}
