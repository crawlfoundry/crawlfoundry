// Readable addresses, slugs and public report links (ADR 0010).
export const addressMessages = {
  adSlug: ['Adresse', 'Address'],
  adSlugChange: ['Adresse ändern', 'Change address'],
  adSlugOrgHint: [
    'Erscheint in jeder Adresse dieser Organisation, zum Beispiel /o/{slug}. Alte Adressen leiten Mitglieder weiter.',
    'Appears in every address of this organization, for example /o/{slug}. Old addresses redirect members.',
  ],
  adSlugFormat: [
    'Kleinbuchstaben, Ziffern und einzelne Bindestriche.',
    'Lowercase letters, digits and single hyphens.',
  ],
  adSlugTaken: ['Diese Adresse ist schon vergeben.', 'This address is already taken.'],
  adSlugSaved: ['Adresse geändert', 'Address changed'],
  adSlugRule: [
    'Du kannst die Adresse alle 30 Tage ändern und sie innerhalb von 60 Minuten einmal korrigieren.',
    'You can change the address every 30 days and correct it once within 60 minutes.',
  ],
  adSlugCorrection: [
    'Du kannst die Adresse bis {date} einmal korrigieren.',
    'You can correct the address once until {date}.',
  ],
  adSlugNext: ['Wieder möglich ab {date}.', 'Available again from {date}.'],
  plTitle: ['Öffentlicher Link', 'Public link'],
  plOpen: ['Öffentliche Links', 'Public links'],
  plIntro: [
    'Wer den Link hat, kann diese Fassung ohne Anmeldung lesen. Gib Berichte mit gekauften Rankings nur an den Kunden dieser Website weiter.',
    'Anyone with the link can read this version without signing in. Share reports with purchased rankings only with this website’s client.',
  ],
  plExpiry: ['Gültig für', 'Valid for'],
  plExpiry30d: ['30 Tage', '30 days'],
  plExpiry90d: ['90 Tage', '90 days'],
  plExpiry1y: ['1 Jahr', '1 year'],
  plExpiryNever: ['Unbegrenzt', 'No expiry'],
  plPassword: ['Passwort (optional)', 'Password (optional)'],
  plPasswordField: ['Passwort', 'Password'],
  plPasswordHint: ['Mindestens 8 Zeichen.', 'At least 8 characters.'],
  plCreate: ['Link erzeugen', 'Create link'],
  plCreated: [
    'Kopiere den Link jetzt. Er wird nur einmal angezeigt.',
    'Copy the link now. It is only shown once.',
  ],
  plCopy: ['Link kopieren', 'Copy link'],
  plRevoke: ['Widerrufen', 'Revoke'],
  plRevoked: ['Widerrufen', 'Revoked'],
  plExpired: ['Abgelaufen', 'Expired'],
  plActive: ['Aktiv', 'Active'],
  plNone: ['Noch kein öffentlicher Link.', 'No public link yet.'],
  plViews: [
    '{count, plural, one {# Aufruf} other {# Aufrufe}}',
    '{count, plural, one {# view} other {# views}}',
  ],
  plUntil: ['bis {date}', 'until {date}'],
  plProtected: ['Mit Passwort', 'Password protected'],
  plUnavailable: [
    'Dieser Bericht ist nicht verfügbar. Der Link ist falsch, abgelaufen oder wurde widerrufen.',
    'This report is not available. The link is wrong, expired or was revoked.',
  ],
  plAskPassword: [
    'Dieser Bericht ist mit einem Passwort geschützt.',
    'This report is password protected.',
  ],
  plWrongPassword: ['Das Passwort stimmt nicht.', 'The password is not correct.'],
  plShow: ['Bericht anzeigen', 'Show report'],
  plLimit: [
    'Höchstens 20 aktive Links je Bericht. Widerrufe zuerst einen alten Link.',
    'At most 20 active links per report. Revoke an old link first.',
  ],
} as const
