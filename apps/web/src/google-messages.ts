export const googleMessages = {
  gcOverview: ['Verbindungen je Website', 'Connections by website'],
  gcFilter: ['Einrichtung', 'Setup'],
  gcAwaitingReport: [
    'Erster Abruf mit dem neuen Zugang steht aus.',
    'Waiting for the first report from the new account.',
  ],
  gcFix: ['Kein Zugriff zum Aktualisieren', 'No permission to refresh'],
  gcWaiting: ['Wartet auf den ersten Seitenaufruf', 'Waiting for the first page view'],
  gcNoSync: ['Noch kein Abruf', 'No reports yet'],
  gcPaused: ['Nach Wiederherstellung pausiert', 'Paused after restore'],
  gcLastRead: ['Letzter Abruf · {date}', 'Last report · {date}'],
  gcSignal: ['Tracking-Signal · {date}', 'Tracking signal · {date}'],
  gcReadStored: ['Stand neu laden', 'Reload status'],
  gcUpdated: ['Stand neu geladen', 'Status reloaded'],
  gcViewWebsite: ['Verbindungen für {domain} bearbeiten', 'Manage connections for {domain}'],
  gcMissingGsc: ['Search Console fehlt', 'Missing Search Console'],
  gcMissingVisitors: ['Besucherdaten fehlen', 'No visitor connection'],
  gcActionNeeded: ['Prüfung erforderlich', 'Needs review'],
  gcUsage: [
    '{count, number} von {total, number} Websites',
    '{count, number} of {total, number} websites',
  ],
  gcConfigure: ['Einrichten', 'Set up'],

  connections: ['Verbindungen', 'Connections'],
  gcConnectHint: [
    'Lege fest, woher die Messwerte für {domain} kommen.',
    'Choose the data source for {domain}.',
  ],
  gcOrgHint: [
    'Verwalte die Zugänge für {name}. Die Property wählst du in den Verbindungen der einzelnen Website.',
    'Manage accounts for {name}. Choose the property in the connections of each website.',
  ],
  gcOrganization: ['Verbindungen der Organisation', 'Organization connections'],
  gcPropertyHint: [
    'Wähle die Search-Console-Property für diese Website.',
    'Choose the Search Console property for this website.',
  ],
  gcAnalyticsHint: [
    'Wähle Crawl Foundry Tracking oder einen eigenen Analysedienst.',
    'Choose Crawl Foundry tracking or your own analytics service.',
  ],
  gcNoAccount: ['Kein Google-Konto verbunden', 'No connected Google account'],
  gcOpen: ['Auswertung öffnen', 'Open report'],
  gcDisabled: ['Modul ausgeschaltet', 'Module disabled'],
  gcLinked: ['Verbunden', 'Connected'],
  gcScope: ['Für diese Website', 'For this website'],
  gcAccountHint: [
    'Verbinde ein Konto oder verwende einen vorhandenen Zugang.',
    'Connect an account or use an existing one.',
  ],
  gcNoneEnabled: [
    'In dieser Organisation sind zurzeit keine Messdienste aktiviert.',
    'No measurement services are currently enabled for this organization.',
  ],

  gcAccount: ['Google-Konto', 'Google account'],
  gcAccounts: ['Google-Konten', 'Google accounts'],
  gcSetup: ['Google-Zugang einrichten', 'Set up Google access'],
  gcTitle: ['{service} für {domain}', '{service} for {domain}'],
  gcIntro: [
    'Wähle ein Google-Konto aus {name}. Im nächsten Schritt bestätigst du die Property für diese Website.',
    'Choose a Google account from {name}. You will confirm the property for this website in the next step.',
  ],
  gcNew: ['Anderes Konto hinzufügen', 'Add another account'],
  gcCreate: ['Google-Konto hinzufügen', 'Add Google account'],
  gcSign: ['Mit Google verbinden', 'Connect with Google'],
  gcName: ['Name für diesen Zugang', 'Name for this connection'],
  gcReadSearch: [
    'Du erlaubst Crawl Foundry, Suchleistung, Sitemaps und Indexstatus zu lesen. An deiner Website ändert sich nichts.',
    'Crawl Foundry can read search performance, sitemaps and indexing status. Your website stays unchanged.',
  ],
  gcReadAnalytics: [
    'Crawl Foundry liest die Besucherzahlen der gewählten Google Analytics 4-Property.',
    'Crawl Foundry reads traffic data for the Google Analytics 4 property you choose.',
  ],
  gcShare: [
    'Zugang mit den Website-Verwaltern von {name} teilen',
    'Share access with website managers in {name}',
  ],
  gcSharing: [
    'Sie können mit diesem Zugang passende Properties für ihre Websites auswählen. Das gilt auch für künftige Verwalter.',
    'They can choose matching properties for their websites with this account. This also applies to future managers.',
  ],
  gcPrivate: ['Nur für mich', 'Only me'],
  gcShared: ['Geteilt', 'Shared'],
  gcBound: ['In Verwendung', 'In use'],
  gcWho: [
    'Website-Mitglieder sehen die abgerufenen Berichte. Dein Google-Zugang bleibt privat, solange du ihn nicht teilst.',
    'Website members see the retrieved reports. Your Google access stays private unless you share it.',
  ],
  gcTest: ['Google-Testmodus', 'Google testing mode'],
  gcExpiry: [
    'Im externen Testmodus kann Google den Zugriff nach sieben Tagen beenden. Verbinde das Konto nach dem Wechsel in den Produktionsmodus erneut.',
    'In external testing mode Google may end access after seven days. Reconnect after switching to production.',
  ],
  gcOperator: [
    'Für diese Installation fehlt der Google-Zugang. Bitte den Betreiber, den OAuth-Client für {service} einzurichten.',
    'Google access has not been configured. Ask the operator to set up the OAuth client for {service}.',
  ],
  gcSteps: [
    'Aktiviere die {api} im Google-Projekt. Richte den Zustimmungsbildschirm und einen OAuth-Client für eine Webanwendung ein. Registriere diese Weiterleitungsadresse exakt.',
    'Enable the {api} in the Google project. Configure the consent screen and a web application OAuth client. Register this exact redirect URI.',
  ],
  gcGrant: [
    'Hinterlege Client-ID, Client-Secret und Teststatus außerhalb der Anwendung in der Betreiberkonfiguration. Starte den Server anschließend neu. Prüfe bei Google, ob eine Verifizierung erforderlich ist.',
    'Store the client ID, client secret and testing status outside the app in the operator configuration. Restart the server. Check with Google whether verification is required.',
  ],
  gcCallback: ['Weiterleitungsadresse', 'Redirect URI'],
  gcProperties: ['Properties abrufen', 'Load properties'],
  gcProperty: ['Property auswählen', 'Choose property'],
  gcConfirm: ['Property verbinden', 'Connect property'],
  gcExact: [
    'Die Auswertung ist auf {domain} begrenzt. Zugriffe auf andere Hosts werden nicht übernommen.',
    'Reports are limited to {domain}. Traffic for other hosts is excluded.',
  ],
  gcNone: ['Keine passende Property gefunden', 'No matching property found'],
  gcHelp: [
    'Prüfe, ob dieses Konto Zugriff auf {domain} hat. Du kannst auch ein anderes Google-Konto wählen.',
    'Make sure this account can access {domain}. You can also choose another Google account.',
  ],
  gcCancel: ['Du hast die Anmeldung bei Google abgebrochen.', 'You cancelled Google sign-in.'],
  gcFailure: [
    'Die Anmeldung ist abgelaufen oder Google hat den Lesezugriff nicht erteilt. Starte die Verbindung noch einmal.',
    'Sign-in expired or Google did not grant read access. Start again.',
  ],
  gcRenew: ['Google-Zugang wechseln', 'Change Google access'],
  gcReplace: [
    'Verbinde dieselbe Property {property} über einen neuen Zugang. Der letzte Bericht bleibt erhalten.',
    'Connect the same property {property} with a new account. The last report is preserved.',
  ],
  gcRemove: ['Zugang entfernen', 'Remove access'],
  gcRemoveHint: [
    'Den Zugang „{name}“ aus der Organisation entfernen? Der gespeicherte Schlüssel wird gelöscht. Die Freigabe bei Google kannst du in deinem Google-Konto widerrufen.',
    'Remove “{name}” from this organization? Its stored credential will be deleted. You can revoke the grant in your Google account.',
  ],
  gcAsk: [
    'Nur Personen mit Zugriff auf das verknüpfte Google-Konto können die Daten aktualisieren.',
    'Only people with access to the linked Google account can refresh this data.',
  ],
  gcManage: ['Konten verwalten', 'Manage accounts'],
  gcAccountReady: [
    'Google-Konto verbunden. Wähle jetzt die passende Property.',
    'Google account connected. Choose a matching property.',
  ],
  gcAccountOnly: [
    'Ein gespeichertes Konto gibt noch keine Messwerte frei. Wähle die Property in der Übersicht der jeweiligen Website aus.',
    'A saved account alone does not share measurements. Choose the property in the overview for each website.',
  ],
  gcStored: ['Der Zugang ist für {name} gespeichert.', 'The account is saved for {name}.'],
} as const
