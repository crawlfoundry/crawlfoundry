const messages = {
  de: {
    paired: (origin: string, name: string) => `App: ${origin} · Konto: ${name || 'Name ausgeblendet'}`,
    ready: 'Verbunden. Lass dieses Fenster offen.',
    signed_out: 'Melde dich in Claude Code mit deinem Abo an.',
    limit: 'Dein Kontingent ist aufgebraucht. Öffne den Starter später erneut.',
    outdated: 'Aktualisiere Claude Code.',
    blocked: 'Claude Code konnte nicht sicher starten. Prüfe deine Installation.',
    missing: 'Claude Code fehlt auf diesem Computer. Installiere es und führe den Befehl erneut aus.',
    code: 'Der Code ist abgelaufen oder schon benutzt. Kopiere in Crawl Foundry einen neuen Befehl.',
    unpaired: 'Dieser Computer ist noch nicht verbunden. Kopiere den Befehl aus Crawl Foundry.',
    ended: 'Die Verbindung ist beendet. Kopiere in Crawl Foundry einen neuen Befehl.',
    error: 'Prüfe deine Verbindung und öffne den Starter erneut.',
  },
  en: {
    paired: (origin: string, name: string) => `App: ${origin} · Account: ${name || 'Name hidden'}`,
    ready: 'Connected. Keep this window open.',
    signed_out: 'Sign in to Claude Code with your subscription.',
    limit: 'You have used your allowance. Open the starter again later.',
    outdated: 'Update Claude Code.',
    blocked: 'Claude Code could not start safely. Check your installation.',
    missing: 'Claude Code is missing on this computer. Install it and run the command again.',
    code: 'The code has expired or was already used. Copy a new command from Crawl Foundry.',
    unpaired: 'This computer is not connected yet. Copy the command from Crawl Foundry.',
    ended: 'The connection has ended. Copy a new command from Crawl Foundry.',
    error: 'Check your connection and open the starter again.',
  },
}
const language =
  new Intl.Locale(Intl.DateTimeFormat().resolvedOptions().locale).language === 'de' ? 'de' : 'en'
export const message = messages[language]

// Ends the program with the one sentence that helps.
export class Stopped extends Error {
  readonly reason: Exclude<keyof typeof message, 'paired' | 'ready'>
  constructor(reason: Stopped['reason']) {
    super('The starter has stopped')
    this.reason = reason
  }
}

export function paired(origin: string, name: string | null, locale: keyof typeof messages = language) {
  const safe = name?.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim() ?? ''
  return messages[locale].paired(origin, safe)
}
