import { adminMessages } from './admin-messages.ts'
import { adminPeopleMessages } from './admin-people-messages.ts'
import { systemMessages } from './system-messages.ts'

export const operatorMessages = {
  ...adminMessages,
  ...adminPeopleMessages,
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
    'SMTP-Konfiguration entfernen? Die Instanz versendet danach keine E-Mails mehr.',
    'Remove SMTP settings? This instance will stop sending email.',
  ],
  mailViaConnect: ['Über Connect', 'Via Connect'],
  mailConnectOn: [
    'Connect schickt nur Hinweise an das zahlende Konto. Codes und Einladungen brauchen deinen eigenen Mailserver.',
    'Connect only sends notices to the paying account. Codes and invitations need your own mail server.',
  ],
  mailConnectStandby: [
    'Bereit. Dein eigener Mailserver hat Vorrang.',
    'Available. Your own mail server takes priority.',
  ],
  mailConnectRemove: [
    'Mailserver entfernen? Dann erhält nur das zahlende Konto Hinweise. Codes und Einladungen entfallen.',
    'Remove your mail server? Only the paying account will receive notices. Codes and invitations will stop.',
  ],
  mailOff: [
    'Nicht eingerichtet. Die Instanz versendet keine E-Mails.',
    'Not set up. This instance sends no email.',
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
