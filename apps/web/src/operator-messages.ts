import { adminMailMessages } from './admin-mail-messages.ts'
import { adminMessages } from './admin-messages.ts'
import { adminPeopleMessages } from './admin-people-messages.ts'
import { operatorBoardMessages } from './operator-board-messages.ts'
import { systemMessages } from './system-messages.ts'

export const operatorMessages = {
  ...adminMailMessages,
  ...adminMessages,
  ...adminPeopleMessages,
  ...operatorBoardMessages,
  ...systemMessages,
  opBackup: ['Datensicherung', 'Backups'],
  opVerified: ['Geprüft', 'Verified'],
  opMissing: ['Keine Sicherung', 'No backup'],
  opUnverified: ['Prüfung fehlt', 'Needs verification'],
  opOutdated: ['Älter als 24 Stunden', 'Over 24 hours old'],
  opFailed: ['Fehlgeschlagen', 'Failed'],
  opUnconfirmed: ['Der Status konnte nicht aktualisiert werden.', 'Could not refresh the status.'],
  mailTitle: ['E-Mail-Versand', 'Email delivery'],
  mailPort: ['Port', 'Port'],
  mailUser: ['Benutzername', 'Username'],
  mailPassword: ['Passwort', 'Password'],
  mailSender: ['Absenderadresse', 'Sender address'],
  mailSend: ['Testmail senden', 'Send test email'],
  mailRemoveConfirm: [
    'Danach verschickt diese Installation keine E-Mails mehr. Neue Konten gibst du selbst frei.',
    'This installation then stops sending email. You approve new accounts yourself.',
  ],
  mailViaConnect: ['Über Connect', 'Via Connect'],
  mailConnectOn: [
    'Connect verschickt schon für dich. Dein eigener Mailserver übernimmt dann alles, auch Kundenberichte, mit deiner Adresse.',
    'Connect already sends for you. Your own mail server then takes over everything, client reports included, with your address.',
  ],
  mailConnectStandby: [
    'Bereit. Dein eigener Mailserver hat Vorrang.',
    'Available. Your own mail server takes priority.',
  ],
  mailConnectRemove: [
    'Danach verschickt Connect, was es für dein Konto anbietet. Kundenberichte gehen dann nur noch als Link raus.',
    'Connect then sends what it offers for your account. Client reports are only shared as a link.',
  ],
  mailConflict: [
    'Die Einstellungen wurden zwischenzeitlich geändert. Bitte prüfe sie erneut.',
    'The settings changed in the meantime. Please review them again.',
  ],
  mailPasswordRequired: [
    'Für diesen Server oder Benutzer ist das Passwort erforderlich.',
    'Enter the password for this server or user.',
  ],
  mailNotConfigured: ['Speichere zuerst die Servereinstellungen.', 'Save the server settings first.'],
  mailFailConnection: ['Server nicht erreichbar', 'Server unreachable'],
  mailFailTimeout: ['Zeitüberschreitung', 'Timed out'],
  mailFailTls: ['TLS-Verbindung oder Zertifikat abgelehnt', 'TLS connection or certificate refused'],
  mailFailAuth: ['Anmeldung abgelehnt', 'Login refused'],
  mailFailRejected: ['Absender oder Empfänger abgelehnt', 'Sender or recipient refused'],
  mailFailUnavailable: ['Server vorübergehend nicht verfügbar', 'Server temporarily unavailable'],
  mailFailSetup: [
    'Konfiguration ungültig oder Serveradresse nicht öffentlich',
    'Invalid configuration or non-public server address',
  ],
} as const
