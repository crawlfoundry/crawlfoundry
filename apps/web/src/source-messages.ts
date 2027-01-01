export const sourceMessages = {
  scNoSearchData: [
    'Für diesen Zeitraum hat Google noch keine Suchdaten geliefert.',
    'Google has not returned search data for this period yet.',
  ],

  scViewCount: [
    '{count, plural, one {Ein Seitenaufruf} other {# Seitenaufrufe}}',
    '{count, plural, one {One page view} other {# page views}}',
  ],
  scRecommended: ['Empfohlen', 'Recommended'],
  scTracking: ['Crawl Foundry Tracking', 'Crawl Foundry Tracking'],
  scLocal: ['Nur für lokale Tests', 'Local testing only'],
  scLocalDesc: [
    'Die Adresse 127.0.0.1 ist nur auf diesem Rechner erreichbar. Für öffentliche Websites braucht die Installation eine öffentliche HTTPS-Adresse.',
    'The address 127.0.0.1 is reachable only from this computer. Public sites require a public HTTPS installation.',
  ],
  scSnippet: ['Tracking-Skript', 'Tracking script'],
  scShow: ['Snippet anzeigen', 'Show snippet'],
  scInsert: [
    "Einmal im '<head>' der Website einbauen und ein bestehendes Umami-Skript ersetzen. Das Skript wartet auf die Einwilligung.",
    "Place this once in your website’s '<head>' and replace any existing Umami script. The script waits for consent.",
  ],
  scConsent: ['Einwilligung über die Website übermitteln', 'Pass consent from the website'],
  scCopy: ['Skript kopieren', 'Copy script'],
  scVerify: ['Installation prüfen', 'Check installation'],
  scPending: ['Noch kein Seitenaufruf empfangen', 'No page view received yet'],
  scPendingHint: [
    'Öffne {domain} mit aktivem Skript und erteile die Einwilligung. Prüfe danach erneut.',
    'Open {domain} with the script installed and grant consent. Then check again.',
  ],
  scMeasured: ['Seitenaufruf empfangen', 'Page view received'],
  scSignal: ['Letztes Signal vom Skript · {time}', 'Latest script signal · {time}'],
  scFirst: ['Der erste Abruf läuft.', 'Fetching the first report.'],
  scRefresh: ['Aktualisieren', 'Refresh'],
  scRefreshWait: ['In {seconds, number} s aktualisieren', 'Refresh in {seconds, number} s'],
  scEvery: ['Bei sichtbarem Reiter alle 5 Min.', 'Every 5 minutes while this tab is visible'],
  scStale: ['Letzter Abruf fehlgeschlagen', 'Last refresh failed'],
  scData: ['Datenstand', 'Data as of'],
  scTried: ['Letzter Versuch', 'Last attempt'],
  scLast: ['Datenstand · {time}', 'As of {time}'],
  scRestoredCounter: [
    'Die Messung pausiert nach der Wiederherstellung. Deine bisherigen Berichte bleiben erhalten.',
    'Measurement is paused after the restore. Your previous reports are still available.',
  ],
  scResumeCounter: ['Messung wieder einrichten', 'Set up measurement again'],
  scResumeWhy: [
    'Wir prüfen den Zähler für {domain}. Deine bisherigen Berichte bleiben erhalten. Ersetze danach das alte Skript auf deiner Website.',
    'We’ll check the counter for {domain}. You keep your previous reports. Then replace the old script on your website.',
  ],
  scResumeAction: ['Zähler übernehmen', 'Reuse counter'],
  scResumeOff: [
    'Der Betreiber muss die integrierte Messung wieder einschalten. Deine bisherigen Berichte bleiben erhalten.',
    'The operator needs to turn built-in measurement back on. Your previous reports are still available.',
  ],
  scResumeFailed: [
    'Der Zähler ließ sich nicht bestätigen. Prüfe, ob die bisherige Website in Umami verfügbar ist, und versuche es erneut.',
    'We could not confirm the counter. Check that the original website is available in Umami and try again.',
  ],
  scRestored: [
    'Verbindung nach Wiederherstellung pausiert. Bitte Quelle trennen und neu verbinden.',
    'Connection paused after restore. Please disconnect and reconnect this source.',
  ],
  scDrop: ['Verbindung trennen', 'Disconnect source'],
  scDropHint: [
    'Gespeicherte Auswertungen und der Zugang zu dieser Quelle werden für {domain} entfernt. Die Daten beim Anbieter bleiben erhalten.',
    'This removes saved reports and access to this source for {domain}. The provider keeps its data.',
  ],
  scRemoveTag: [
    'Entferne auch das Tracking-Skript auf der Website. Es nimmt nach der Trennung keine Daten mehr an.',
    'Also remove the tracking script from your website. It stops accepting data after you disconnect.',
  ],
  scUser: ['Benutzername', 'Username'],
  scPass: ['Passwort', 'Password'],
  scFailed: ['Abruf nicht möglich', 'Could not retrieve data'],
  scAccess: [
    'Prüfe die Anmeldedaten und die Leserechte für die Website.',
    'Check your credentials and read access to this website.',
  ],
  scDown: [
    'Der Dienst ist gerade nicht erreichbar. Versuche es später erneut.',
    'The service is unreachable. Please try again later.',
  ],
  scQuota: [
    'Das Abruflimit ist erreicht. Versuche es später erneut.',
    'The request limit was reached. Please try again later.',
  ],
  scWrong: [
    'Die Website stimmt nicht mehr mit der gewählten Quelle überein.',
    'The site no longer matches the selected source.',
  ],
  scSetup: [
    'Die Installation ist für diese Verbindung nicht eingerichtet.',
    'This installation is not configured for this connection.',
  ],
  scBad: [
    'Die Antwort des Anbieters konnte nicht ausgewertet werden.',
    'The provider returned an unreadable response.',
  ],
  scInputs: [
    'Prüfe die Adresse und die ausgefüllten Felder.',
    'Check the address and the completed fields.',
  ],
  scWaiting: ['Es liegen noch keine Messwerte vor.', 'No measurements are available yet.'],
  scAll: ['Ganze Website', 'Entire site'],
  scInteraction: ['Scrolltiefe und Klicks', 'Scroll depth and clicks'],
  scScroll: ['Lesetiefe', 'Reading depth'],
  scLinks: ['Häufigste Klickziele', 'Most clicked links'],
  scDead: ['Klicks ohne erkennbares Ziel', 'Clicks with no obvious target'],
  scMap: ['Klicks nach Seitenbereich', 'Clicks by page area'],
  scNoEvents: [
    'Bislang wurden keine Interaktionen gemessen.',
    'No interactions have been recorded yet.',
  ],
  scDepthHint: [
    'Anteil der erfassten Aufrufe, bei denen die jeweilige Seitentiefe erreicht wurde.',
    'Percentage of tracked page views that reached each page depth.',
  ],
  scTop: ['Häufigste Seite · {name}', 'Top page · {name}'],
  scPeriod: ['Letzte 30 Tage', 'Last 30 days'],
  scView: ['Besucher ansehen', 'View visitors'],
  scDone: ['Fertig', 'Done'],
} as const
