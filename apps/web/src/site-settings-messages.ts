export const siteSettingsMessages = {
  ssSections: ['Bereiche der Einstellungen', 'Settings sections'],
  ssPersonal: ['Persönlich', 'Personal'],
  ssEditSite: ['Angaben ändern', 'Edit details'],
  ssEditName: ['Name ändern', 'Change name'],
  ssMarketLanguage: ['Markt und Sprache', 'Market and language'],
  ssPassword: ['Passwort', 'Password'],
  ssPasswordHint: ['Beim Ändern enden alle anderen Sitzungen.', 'Changing it ends all other sessions.'],
  ssSiteHelp: [
    'Name und Markt gelten als Vorgabe in den Werkzeugen.',
    'Tools use this name and market by default.',
  ],
  ssDomainHelp: [
    'Die Domain ist fest mit den Prüfungen verbunden. Lege für eine andere Domain eine neue Website an.',
    'Audits are tied to this domain. Add a new website to use a different domain.',
  ],
  ssMarketHelp: [
    'Vorgabe für Keywords, Rankings und Prompts.',
    'Defaults for keywords, rankings and prompts.',
  ],
  ssInvalidName: [
    'Gib einen Namen mit 1 bis 100 Zeichen ein. Leerzeichen allein reichen nicht aus.',
    'Enter a name of 1 to 100 characters. Include at least one non-space character.',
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
  ssUpdates: ['Hinweise in Crawl Foundry', 'Updates in Crawl Foundry'],
  ssDelivery: [
    'Hier siehst du, was auf deiner Website ansteht. E-Mail-Versand ist nicht eingerichtet.',
    'Review outstanding items for your website here. Email delivery is not configured.',
  ],
  ssFailedRuns: ['Fehlgeschlagene Läufe', 'Failed runs'],
  ssFailedCount: [
    '{n, plural, =0 {Keine fehlgeschlagenen Läufe} one {Ein Lauf ist fehlgeschlagen} other {# Läufe sind fehlgeschlagen}}',
    '{n, plural, =0 {No failed runs} one {One run failed} other {# runs failed}}',
  ],
  ssOpenJobs: ['Aufträge ansehen', 'View jobs'],
  ssPending: ['Offene Entscheidungen', 'Pending decisions'],
  ssPendingCount: [
    '{n, plural, =0 {Keine offenen Arbeitspakete} one {Ein Arbeitspaket wartet auf eine Entscheidung} other {# Arbeitspakete warten auf eine Entscheidung}}',
    '{n, plural, =0 {No pending work packages} one {One work package awaits a decision} other {# work packages await a decision}}',
  ],
  ssSources: ['Daten aktualisieren', 'Update data'],
  ssOutdated: ['{source} · Letzter Abruf am {date}', '{source} · Last retrieved on {date}'],
  ssNoData: ['{source} · Noch kein Abruf', '{source} · No data retrieved yet'],
  ssApprovals: ['Freigaben', 'Approvals'],
  ssApprovalHelp: [
    'Im Action Center kannst du die Umsetzung bestätigen oder eine Änderung ablehnen.',
    'Confirm an applied change or decline it in the Action Center.',
  ],
  ssPermissions: ['Zugriff für Agenten', 'Agent access'],
  ssNoActions: [
    'Leseschlüssel erlauben keine Änderungen an der Website und keine Veröffentlichungen.',
    'Read keys cannot be used to change the website or publish content.',
  ],
  ssManage: ['Zugriff verwalten', 'Manage access'],
  ssActiveKeys: ['Aktive Leseschlüssel', 'Active read keys'],
} as const
