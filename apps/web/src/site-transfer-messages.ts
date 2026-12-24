export const siteTransferMessages = {
  stPaused: [
    'Für diese Website sind Änderungen während der Übergabe pausiert.',
    'Changes to this website are paused during the transfer.',
  ],
  stReadOnly: [
    'Die Website ist schreibgeschützt. Die Kundenzuordnung bleibt bestehen.',
    'This website is read-only. The current client assignment stays in place.',
  ],
  stStatus: ['Übergabe ansehen', 'View transfer'],
  stSend: ['Website übergeben', 'Transfer website'],
  stReceive: ['Website übernehmen', 'Receive website'],
  stIssue: ['Empfangscode erstellen', 'Create receiving code'],
  stCode: ['Empfangscode', 'Receiving code'],
  stCodeFormat: [
    'Kopiere den vollständigen Empfangscode mit allen 43 Zeichen.',
    'Copy the full 43-character receiving code.',
  ],
  stCopy: ['Code kopieren', 'Copy code'],
  stWithdrawCode: ['Code zurückziehen', 'Revoke code'],
  stIssueHelp: [
    'Für eine Website aus einer anderen Organisation dieser Installation. Der Code gilt 24 Stunden. Du prüfst die Übergabe vor der Annahme.',
    'For one website from another organization on this installation. The code lasts 24 hours. Review the transfer before accepting it.',
  ],
  stIssued: [
    'Gib den Code nur an die Inhaberin oder den Inhaber der bisherigen Organisation weiter. Er wird einmal angezeigt und gilt für eine Übergabe an {name}.',
    'Share this code only with the owner of the current organization. It is shown once and is good for one transfer to {name}.',
  ],
  stValid: ['Gültig bis {date}', 'Valid until {date}'],
  stSendHelp: [
    'Die Zielorganisation erstellt den Empfangscode in ihren Organisationseinstellungen. Beide Seiten bestätigen die Übergabe von {domain}.',
    'The recipient creates a receiving code in organization settings. Both owners confirm the transfer of {domain}.',
  ],
  stCodeHelp: [
    'Gib den Code der Zielorganisation ein. Du kannst Ziel und Umfang vor der Übergabe prüfen.',
    'Enter the receiving organization’s code. You can check the recipient and the data before offering the website.',
  ],
  stCheck: ['Ziel prüfen', 'Check recipient'],
  stReview: ['Übergabe prüfen', 'Review transfer'],
  stVerify: ['Empfänger und Datenumfang', 'Recipient and data'],
  stOffer: ['Übergabe anbieten', 'Offer transfer'],
  stAccept: ['Website übernehmen', 'Accept transfer'],
  stDecline: ['Übergabe ablehnen', 'Decline transfer'],
  stWithdraw: ['Übergabe zurückziehen', 'Withdraw offer'],
  stFrom: ['Von', 'From'],
  stTo: ['An', 'To'],
  stSettings: [
    'Markt {market} · Sprache {language} · Seitenlimit {limit}',
    'Market {market} · Language {language} · Page limit {limit}',
  ],
  stConditions: [
    'Website-ID und Vorgaben bleiben erhalten. Kundenzuordnung und Anzeigename entfallen. Prüfungen starten per HTML-Export.',
    'Site ID and settings stay. The client assignment and display name are cleared. Audits start from HTML exports.',
  ],
  stAccess: [
    'Mit Annahme verfallen bisherige Zugriffe, Einladungen und Leseschlüssel der Website. Es gelten die Teamrollen der Zielorganisation.',
    'Acceptance revokes prior site access, invitations and read keys. The recipient’s team roles apply.',
  ],
  stPause: [
    'Bis zur Entscheidung oder zum Ablauf ist die Website schreibgeschützt.',
    'The website stays read-only until a decision or expiry.',
  ],
  stPending: [
    'Die Übergabe an {name} ist offen. Änderungen und Prüfungen pausieren bis zur Entscheidung oder bis {date}.',
    'The transfer to {name} is pending. Changes and audits are paused until a decision is made or until {date}.',
  ],
  stIncoming: ['Angebot von {name} · bis {date}', 'From {name} · until {date}'],
  stApproveSend: [
    'Ich bestätige das Ziel und gebe die aufgeführten Daten zur Übergabe frei.',
    'I confirm the recipient and approve the listed data for transfer.',
  ],
  stApproveAccept: [
    'Ich bestätige die Herkunft und übernehme die Website mit den aufgeführten Daten.',
    'I confirm the source and accept the website with the listed data.',
  ],
  stKeywords: [
    '{count, plural, one {# Keyword} other {# Keywords}} mit Themen, Listen, Standort, Gerät und Tracking-Auswahl',
    '{count, plural, one {# keyword} other {# keywords}} with topics, lists, location, device and tracking selection',
  ],
  stMetrics: [
    '{count, plural, one {# eigene Keyword-Messung} other {# eigene Keyword-Messungen}} mit Kennzahlen und Trends',
    '{count, plural, one {# manual or imported keyword reading} other {# manual or imported keyword readings}} with metrics and trends',
  ],
  stRankings: [
    '{count, plural, one {# eigene Ranking-Messung} other {# eigene Ranking-Messungen}} mit Suchergebnissen, Titeln und URLs',
    '{count, plural, one {# manual or imported rank measurement} other {# manual or imported rank measurements}} with results, titles and URLs',
  ],
  stCancelHint: [
    '{domain} bleibt in der bisherigen Organisation. Der Code verfällt.',
    '{domain} stays in the current organization. The code expires.',
  ],
  stRevokeHint: [
    'Der Empfangscode für {name} wird sofort ungültig.',
    'The receiving code for {name} will expire immediately.',
  ],
  stInvalid: [
    'Der Code ist ungültig, abgelaufen oder gehört zur eigenen Organisation.',
    'This code is invalid, expired or belongs to your own organization.',
  ],
  stExpired: ['Der Empfangscode ist abgelaufen.', 'The receiving code has expired.'],
  stBlocked: ['Übergabe derzeit nicht möglich', 'Transfer currently unavailable'],
  stChanged: [
    'Die Website, der Datenumfang oder die Inhaberschaft hat sich geändert. Prüfe die Übergabe mit einem neuen Code.',
    'The website, data or ownership has changed. Review the transfer with a new code.',
  ],
  stConflict: [
    'Die Domain ist im Ziel bereits vorhanden.',
    'The receiving organization already has this domain.',
  ],
  stCapacity: [
    'Die Zielorganisation hat ihr Website-Limit erreicht.',
    'The receiving organization has reached its site limit.',
  ],
  stJobs: [
    'Aufträge oder Suchvorschläge sind noch offen.',
    'Jobs or search suggestions are still pending.',
  ],
  stFunds: [
    'Offene Reservierungen, eigene Budgets oder ein abweichender Abrechnungstarif verhindern den Wechsel.',
    'Open reservations, custom budgets or a different billing rate prevent the transfer.',
  ],
  stConnections: [
    'Für diese Website bestehen Messdaten, Verbindungen, ein GitHub-Projekt oder eine Prüffreigabe.',
    'This website has measurement data, connections, a GitHub project or an audit authorization.',
  ],
  stSchedules: [
    'Ranking-Kampagnen, KI-Zeitpläne oder frühere KI-Läufe sind an die bisherige Organisation gebunden.',
    'Rank campaigns, AI schedules or prior AI runs are tied to the current organization.',
  ],
  stInvitations: [
    'Eine offene Einladung umfasst auch andere Websites. Ziehe sie im Team zurück und lade dort erneut ein.',
    'A pending invitation also covers other sites. Revoke it under Team and issue a new invitation there.',
  ],
  stDocuments: [
    'Dokumente, Berichte, Aufgaben und gespeicherte Unternehmen können private Angaben enthalten und bleiben in der bisherigen Organisation. Unternehmen entfernst du unter Lokale Rankings bei „Unternehmen wählen“.',
    'Documents, reports, tasks and saved businesses may contain private information and stay in the current organization. Remove businesses under Local rankings at “Choose a business”.',
  ],
  stProvider: [
    'Die Keyword-Historie enthält gebundene Aufträge oder das Modul ist deaktiviert.',
    'The keyword history includes restricted orders or the module is disabled.',
  ],
  stAudits: [
    'Die Historie kann nur vollständig übergeben werden, wenn alle Prüfungen eigene, abgeschlossene HTML-Exporte für die aktuelle Kundenzuordnung sind und die Details noch vorliegen.',
    'The entire history can only be transferred if every audit is your own completed HTML export for the current client and its details are still available.',
  ],
  stAuditHistory: [
    '{count, plural, one {# statische HTML-Prüfung} other {# statische HTML-Prüfungen}} mit {pages, plural, one {# geprüften Seite} other {# geprüften Seiten}} einschließlich URLs, Seitentexten, Links und Befunden',
    '{count, plural, one {# static HTML audit} other {# static HTML audits}} covering {pages, plural, one {# page} other {# pages}}, including URLs, page text, links and findings',
  ],
  stAuditAccess: [
    'Nur das angemeldete Website-Team kann die Prüfungen bis zum Kundenwechsel lesen. HTML-Dateien, alte Aufträge und Abrechnungen bleiben ausgeschlossen.',
    'Only the signed-in site team can read these audits until the client changes. HTML files, old jobs and billing data are excluded.',
  ],
  stReceiptChange: [
    'Beim Kundenwechsel verliert das gesamte Team dauerhaft den Zugriff auf die übernommenen HTML-Prüfungen und die daraus erstellten Arbeitspakete.',
    'Changing the client permanently ends access for the entire team to the received HTML audits and any work packages created from them.',
  ],
} as const
