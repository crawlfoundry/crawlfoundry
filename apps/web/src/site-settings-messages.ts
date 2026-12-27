export const siteSettingsMessages = {
  ssSections: ['Bereiche der Einstellungen', 'Settings sections'],
  ssPersonal: ['Persönlich', 'Personal'],
  ssEditName: ['Name ändern', 'Change name'],
  ssPassword: ['Passwort', 'Password'],
  ssPasswordHint: ['Beim Ändern enden alle anderen Sitzungen.', 'Changing it ends all other sessions.'],
  ssDomainHelp: [
    'Die Domain ist fest mit den Prüfungen verbunden. Lege für eine andere Domain eine neue Website an.',
    'Audits are tied to this domain. Add a new website to use a different domain.',
  ],
  ssMarketHelp: [
    'Vorgabe für Keywords, Rankings und Prompts.',
    'Defaults for keywords, rankings and prompts.',
  ],
  ssSaving: ['Wird gespeichert …', 'Saving…'],
  ssCustomer: ['Kunde', 'Client'],
  ssCustomerHelp: [
    'Die Zuordnung regelt den Zugriff über den Kunden. In der Kundenansicht sind nur freigegebene Berichte sichtbar.',
    'This assignment controls access through the client. The client view shows shared reports only.',
  ],
  ssCustomerNone: ['Kein Kunde', 'No client'],
  ssAssignmentPaused: [
    'Warte mit der Zuordnung, bis alle Aufträge der Website abgeschlossen oder geklärt sind.',
    'Finish or resolve pending jobs for this website before changing its assignment.',
  ],
  ssOpenJobs: ['Aufträge ansehen', 'View jobs'],
} as const
