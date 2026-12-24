// The token stays in the fragment, so no server or proxy log ever holds it.
export const link = (origin: string, path: string, token: string) =>
  new URL(path + '#' + token, origin).href

export const resetText = (url: string) =>
  [
    'Für dein Konto bei Crawl Foundry wurde ein neues Passwort angefordert. Öffne diesen Link innerhalb einer Stunde:',
    '',
    url,
    '',
    'Danach bist du auf allen Geräten abgemeldet. Hast du nichts angefordert, ignoriere diese E-Mail.',
    '',
    'A new password was requested for your Crawl Foundry account. Open the link above within one hour. You will then be signed out on all devices. If you did not expect this, ignore this email.',
  ].join('\r\n')
export const inviteText = (organization: string, url: string) =>
  [
    `Du wurdest eingeladen, bei Crawl Foundry in ${organization} mitzuarbeiten. Der Link gilt sieben Tage:`,
    '',
    url,
    '',
    `You have been invited to work with ${organization} on Crawl Foundry. The link above is valid for seven days.`,
  ].join('\r\n')
export const emailText = (url: string) =>
  [
    'Diese Adresse soll künftig zu deinem Konto bei Crawl Foundry gehören. Bestätige sie innerhalb einer Stunde:',
    '',
    url,
    '',
    'Bis dahin bleibt alles, wie es ist. Hast du nichts geändert, ignoriere diese E-Mail.',
    '',
    'This address is to become the address of your Crawl Foundry account. Confirm it with the link above within one hour. Until then nothing changes. If you did not ask for this, ignore this email.',
  ].join('\r\n')
export const takenText = [
  'Jemand wollte diese Adresse für ein Konto bei Crawl Foundry eintragen. Sie gehört aber schon zu deinem Konto, deshalb wurde nichts geändert. Du musst nichts tun.',
  '',
  'Someone tried to use this address for a Crawl Foundry account. It already belongs to yours, so nothing was changed. You do not need to do anything.',
].join('\r\n')
// Without the new address, because the old mailbox may no longer be the person's own.
export const changedText = [
  'Die E-Mail-Adresse deines Kontos bei Crawl Foundry wurde geändert. Diese Adresse gehört nicht mehr dazu.',
  '',
  'Warst du das nicht, wende dich an den Betreiber dieser Installation.',
  '',
  'The email address of your Crawl Foundry account was changed. This address no longer belongs to it. If this was not you, contact the operator of this installation.',
].join('\r\n')
