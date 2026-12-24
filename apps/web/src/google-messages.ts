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
  gcSources: ['Messwerte', 'Data sources'],
  gcConnectHint: [
    'Lege fest, woher die Messwerte für {domain} kommen.',
    'Choose the data source for {domain}.',
  ],
  gcOrgHintShort: ['Die Property wählst du je Website.', 'Choose the property per website.'],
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

  gcAccounts: ['Google-Konten', 'Google accounts'],
  gcSetup: ['Google-Zugang einrichten', 'Set up Google access'],
  gcTitle: ['{service} für {domain}', '{service} for {domain}'],
  gcNew: ['Anderes Konto hinzufügen', 'Add another account'],
  gcCreate: ['Google-Konto hinzufügen', 'Add Google account'],
  gcSign: ['Mit Google anmelden', 'Sign in with Google'],
  gcOwnName: ['Google-Konto von {name}', 'Google account of {name}'],
  gcThen: [
    'Nach der Anmeldung suchen wir die passende Property für {domain}.',
    'After you sign in, we look for the matching property for {domain}.',
  ],
  gcWho: [
    'Dein Google-Zugang bleibt privat. Du kannst ihn später in den Einstellungen teilen.',
    'Your Google access stays private. You can share it later in the settings.',
  ],
  gcTest: [
    'Google-Testmodus: Google kann den Zugriff nach sieben Tagen beenden.',
    'Google testing mode: Google may end access after seven days.',
  ],

  gcSearching: ['Suche nach {domain}', 'Looking for {domain}'],
  gcSearchingIn: [
    'Wir prüfen {service} in deinen Google-Konten.',
    'Checking {service} in your Google accounts.',
  ],
  gcAgain: ['Erneut suchen', 'Search again'],
  gcFound: ['Passende Property gefunden', 'Found the matching property'],
  gcChoose: ['Property für {domain} wählen', 'Choose the property for {domain}'],
  gcOnlyParts: [
    'Keine Property für die ganze Website {domain}. Diese decken nur einen Teil ab:',
    'No property covers all of {domain}. These cover only a part:',
  ],
  gcReachDomain: ['Ganze Domain mit allen Unterdomains', 'Whole domain with all subdomains'],
  gcReachHttps: [
    'Nur Adressen mit https:// auf genau diesem Host',
    'Only https:// pages on this exact host',
  ],
  gcReachHttp: ['Nur Adressen mit http:// ohne Verschlüsselung', 'Only unencrypted http:// pages'],
  gcReachPart: ['Nur der Bereich {path}', 'Only the section {path}'],
  gcReachAnalytics: ['Property {id}', 'Property {id}'],
  gcConfirm: ['Verbinden', 'Connect'],
  gcNone: ['Keine passende Property', 'No matching property'],
  gcNoneAll: [
    'Keines der verbundenen Google-Konten hat Zugriff auf {domain}.',
    'None of the connected Google accounts can access {domain}.',
  ],
  gcNoneSome: [
    'In den erreichbaren Google-Konten gibt es keine Property für {domain}.',
    'The accounts we could reach have no property for {domain}.',
  ],
  gcNoneTarget: [
    'Kein weiteres Google-Konto hat Zugriff auf die verbundene Property {property}.',
    'No other Google account can access the connected property {property}.',
  ],
  gcMissing: [
    'Vielleicht ist die Website in der Search Console noch nicht angelegt oder nicht bestätigt.',
    'The website may not be added or verified in Search Console yet.',
  ],
  gcMissingStream: [
    'Der Web-Datenstream der Property muss genau diese Domain nennen.',
    'The web data stream of the property has to name exactly this domain.',
  ],
  gcUnread: ['Suche nicht möglich', 'Search not possible'],
  gcUnreadHint: [
    'Ob es eine Property für {domain} gibt, ist deshalb noch offen.',
    'We cannot tell yet whether there is a property for {domain}.',
  ],
  gcExpired: ['Zugriff abgelaufen oder widerrufen', 'Access expired or revoked'],
  gcExpiredOther: [
    'Zugriff abgelaufen. Die Person, die es verbunden hat, muss sich neu anmelden.',
    'Access expired. The person who connected it has to sign in again.',
  ],
  gcDown: ['Google ist gerade nicht erreichbar.', 'Google cannot be reached right now.'],
  gcQuota: [
    'Google lässt gerade keine weiteren Abrufe zu. Versuche es in einigen Minuten noch einmal.',
    'Google does not allow more requests right now. Try again in a few minutes.',
  ],
  gcApi: [
    'Die Schnittstelle ist im Google-Projekt nicht aktiviert. Das richtet der Betreiber ein.',
    'The API is not enabled in the Google project. The operator can set it up.',
  ],
  gcOdd: ['Google hat unerwartet geantwortet.', 'Google sent an unexpected answer.'],
  gcRenewLogin: ['Neu anmelden', 'Sign in again'],
  gcRenewed: ['Zugriff erneuert', 'Access renewed'],
  gcSteady: ['Diese Website ist verbunden', 'This website is connected'],
  gcReadNow: ['Daten abrufen', 'Load data'],

  gcEdit: ['Konto bearbeiten', 'Edit account'],
  gcName: ['Name', 'Name'],
  gcShare: ['Mit den Website-Verwaltern von {name} teilen', 'Share with website managers in {name}'],
  gcSharing: [
    'Sie können mit diesem Zugang passende Properties für ihre Websites auswählen. Das gilt auch für künftige Verwalter.',
    'They can choose matching properties for their websites with this account. This also applies to future managers.',
  ],
  gcUnshared: [
    'Nur du kannst mit diesem Konto Websites verbinden und Daten abrufen.',
    'Only you can connect websites and load data with this account.',
  ],
  gcPrivate: ['Nur für mich', 'Only me'],
  gcShared: ['Geteilt', 'Shared'],
  gcBound: ['in Verwendung', 'in use'],

  gcReadSearch: [
    'Crawl Foundry liest Suchleistung, Sitemaps und Indexstatus. An deiner Website ändert sich nichts.',
    'Crawl Foundry reads search performance, sitemaps and indexing status. Your website stays unchanged.',
  ],
  gcReadAnalytics: [
    'Crawl Foundry liest die Besucherzahlen der gewählten Google Analytics 4-Property.',
    'Crawl Foundry reads traffic data for the Google Analytics 4 property you choose.',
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
  gcCancel: ['Du hast die Anmeldung bei Google abgebrochen.', 'You cancelled Google sign-in.'],
  gcFailure: [
    'Die Anmeldung ist abgelaufen oder Google hat den Lesezugriff nicht erteilt. Starte die Verbindung noch einmal.',
    'Sign-in expired or Google did not grant read access. Start again.',
  ],
  gcRenew: ['Google-Zugang wechseln', 'Change Google access'],
  gcRemove: ['Zugang entfernen', 'Remove access'],
  gcRemoveHint: [
    'Den Zugang „{name}“ aus der Organisation entfernen? Der gespeicherte Schlüssel wird gelöscht. Die Freigabe bei Google kannst du in deinem Google-Konto widerrufen.',
    'Remove “{name}” from this organization? Its stored credential will be deleted. You can revoke the grant in your Google account.',
  ],
  gcAsk: [
    'Nur Personen mit Zugriff auf das verknüpfte Google-Konto können die Daten aktualisieren.',
    'Only people with access to the linked Google account can refresh this data.',
  ],
} as const
