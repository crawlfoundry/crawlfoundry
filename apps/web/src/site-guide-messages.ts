// The windows that connect a service to one website. *Words* of a provider stay as it writes
// them, [slot|words] become a link or a button.
export const siteGuideMessages = {
  // Every service
  gsFor: ['{name} für {domain}', '{name} for {domain}'],
  gsLooking: ['Einen Moment, wir sehen nach.', 'One moment, we are looking.'],
  gsReading: ['Liest den Stand der Verbindung', 'Reading the state of the connection'],
  gsStepSign: ['Anmelden', 'Sign in'],
  gsStepMatch: ['Zuordnen', 'Match'],
  gsReadsOnly: ['Wir lesen nur, geändert wird nichts.', 'We only read and change nothing.'],
  gsSignTitle: ['Bei {name} anmelden', 'Sign in to {name}'],
  gsSignAgain: ['Neu anmelden', 'Sign in again'],
  gsTakeAccount: ['Nimm das Konto, in dem {domain} steht.', 'Use the account that holds {domain}.'],
  gsCancelled: [
    'Du hast die Anmeldung abgebrochen. Melde dich noch einmal an.',
    'You cancelled the sign-in. Please sign in once more.',
  ],
  gsSignFailed: ['Die Anmeldung hat nicht geklappt.', 'The sign-in did not work.'],
  gsLinked: ['{name} ist verbunden', '{name} is connected'],
  gsLinkedWhy: ['Die Zahlen findest du in der Übersicht.', 'You find the numbers in the overview.'],
  gsBroken: ['{name} liefert keine Zahlen', '{name} delivers no numbers'],
  gsDataStays: [
    'Deine bisherigen Zahlen bleiben, auch mit neuem Zugang.',
    'The numbers so far stay, also with a new access.',
  ],
  gsDaily: ['Neue Zahlen kommen jeden Tag von allein.', 'New numbers arrive every day on their own.'],
  gsNotDaily: [
    'Neue Zahlen kommen nur auf Knopfdruck. [on|Jeden Tag abrufen]',
    'New numbers only arrive when you ask. [on|Fetch every day]',
  ],
  gsArrives: ['Die Zahlen kommen an.', 'The numbers arrive.'],
  gsJustNow: [
    'Gerade erst geprüft. Versuche es gleich noch einmal.',
    'Checked just now. Try again in a moment.',
  ],
  gsFailed: ['Das hat nicht geklappt. Versuche es noch einmal.', 'That did not work. Please try again.'],
  gsShowNumbers: ['Zahlen ansehen', 'Show the numbers'],
  gsCheckNow: ['Jetzt prüfen', 'Check now'],
  gsAnew: ['Neu verbinden', 'Connect again'],
  gsDrop: ['Trennen', 'Disconnect'],
  gsManage: ['{name} öffnen', 'Open {name}'],
  gsLastNumbers: ['Letzte Zahlen', 'Latest numbers'],
  gsNoNumbers: ['Noch keine', 'None yet'],
  gsStored: ['Verschlüsselt gespeichert', 'Stored encrypted'],
  gsNotValid: ['Gilt nicht mehr', 'No longer valid'],
  gsNotLinked: ['Nicht verbunden', 'Not connected'],
  gsShare: ['Auch für andere Websites', 'For other websites too'],
  gsShareWhy: ['Dein Team darf diese Anmeldung mitnutzen.', 'Your team may use this sign-in too.'],
  gsLocked: ['{name} ist noch gesperrt', '{name} is not open yet'],
  gsLockedWhy: [
    'Das macht einmal der Betreiber. Danach meldest du dich nur noch an.',
    'The operator does this once. After that you only sign in.',
  ],
  gsLockedSend: ['Schick dem Betreiber diesen Link.', 'Send this link to the operator.'],
  gsServicesOff: [
    'Der Betreiber hat Verbindungen zu anderen Diensten ausgeschaltet.',
    'The operator switched off connections to other services.',
  ],
  gsNoRight: ['Dir fehlt das Recht dafür', 'You are not allowed to do this'],
  gsNoRightWhy: [
    'Verbinden darf, wer diese Website verwaltet.',
    'Whoever manages this website may connect services.',
  ],
  gsUnknown: ['Verbindung', 'Connection'],

  // Why no numbers arrive
  gsNoAccess: ['{name} lehnt den Zugang ab.', '{name} refuses the access.'],
  gsNoAnswer: ['{name} antwortet nicht.', '{name} does not answer.'],
  gsGone: ['{domain} gibt es dort nicht mehr.', '{domain} is no longer there.'],
  gsQuota: [
    '{name} lässt gerade keine weiteren Abrufe zu. Versuche es später noch einmal.',
    '{name} allows no more requests right now. Try again later.',
  ],
  gsUnreadable: ['{name} hat unerwartet geantwortet.', '{name} sent an unexpected answer.'],
  gsRestored: [
    'Nach dem Einspielen einer Sicherung braucht {name} den Zugang noch einmal.',
    'After restoring a backup, {name} needs its access once more.',
  ],

  // Google
  gsTesting: [
    'Wir lesen nur. Im Testmodus von Google endet der Zugang nach sieben Tagen.',
    'We only read. In the testing mode of Google the access ends after seven days.',
  ],
  gsBothTicks: ['Setze beide Haken.', 'Tick both boxes.'],
  gsOneTick: ['Setze den Haken.', 'Tick the box.'],
  gsTicksLabel: ['Crawl Foundry darf lesen', 'Crawl Foundry may read'],
  gsWhichGoogle: [
    'Welches Konto? Sieh nach [link|bei Google].',
    'Which account? Look it up [link|at Google].',
  ],
  gsAnd: [' und ', ' and '],
  gsAllowed: ['Freigegeben: {service}.', 'Allowed: {service}.'],
  gsLookingFor: ['Sucht {domain} in deinem Konto', 'Looking for {domain} in your account'],
  gsLeftOut: ['{service} fehlt.', '{service} is missing.'],
  gsLeftOutFix: [
    'Melde dich noch einmal an und setze auch diesen Haken.',
    'Sign in once more and tick this box too.',
  ],
  gsOrOn: ['Oder mach ohne weiter.', 'Or go on without it.'],
  gsNotIn: [
    '{service} kennt {domain} in diesem Konto nicht.',
    '{service} has no {domain} in this account.',
  ],
  gsNotInFix: [
    'Nimm ein anderes Konto oder [link|lege sie dort an].',
    'Use another account or [link|add it there].',
  ],
  gsExpired: [
    'Die Anmeldung für {service} gilt nicht mehr. Melde dich noch einmal an.',
    'The sign-in for {service} is no longer valid. Please sign in once more.',
  ],
  gsRetry: ['[again|Nochmal versuchen]', '[again|Try again]'],
  gsBelongs: ['Gehört das zu {domain}?', 'Does this belong to {domain}?'],
  gsPreselected: [
    'Es passt zu deiner Adresse und ist schon ausgewählt.',
    'It matches your address and is already chosen.',
  ],
  gsChooseFitting: ['Wähle, was zu deiner Website gehört.', 'Choose what belongs to your website.'],
  gsNotListed: [
    'Nicht dabei? [other|Mit anderem Konto anmelden]',
    'Not listed? [other|Sign in with another account]',
  ],
  gsAccount: ['Konto', 'Account'],
  gsWhichAccount: ['Welches Konto liest {service}?', 'Which account reads {service}?'],
  gsOtherAccount: ['Mit anderem Konto anmelden', 'Sign in with another account'],
  gsTakeOver: ['Übernehmen', 'Use this one'],
  gsInUse: ['Liest gerade', 'In use'],
  gsSameSite: ['Das Konto muss {target} sehen dürfen.', 'The account must be allowed to see {target}.'],
  gsDropGoogle: ['Google trennen', 'Disconnect Google'],
  gsTaken: ['{name} zählt die Besucher schon', '{name} already counts the visitors'],
  gsTakenWhy: ['Zum Wechseln trennst du zuerst {name}.', 'To switch, disconnect {name} first.'],
  gsClicks: ['Klicks bei Google', 'Clicks on Google'],
  gsVisitors: ['Besucher', 'Visitors'],
  gsLastDays: [
    '{count, plural, one {Letzter Tag} other {Letzte # Tage}}',
    '{count, plural, one {Last day} other {Last # days}}',
  ],

  // Bing
  gsAllowReading: ['Erlaube das Lesen.', 'Allow reading.'],
  gsAllow: ['Erlauben', 'Allow'],
  gsWhichBing: [
    'Welches Konto? Sieh nach in [link|Bing Webmaster].',
    'Which account? Look it up in [link|Bing Webmaster].',
  ],
  gsBingFound: [
    '{domain} ist gefunden, die ersten Zahlen sind da.',
    '{domain} is found and the first numbers are here.',
  ],
  gsBingComing: [
    '{domain} ist gefunden, die ersten Zahlen kommen gerade.',
    '{domain} is found and the first numbers are arriving.',
  ],
  gsBingMissing: ['{domain} fehlt im Konto.', '{domain} is not in this account.'],
  gsBingAdd: [
    '[link|Füge sie bei Bing hinzu], am schnellsten mit *Import*.',
    '[link|Add it at Bing], *Import* is the quickest way.',
  ],
  gsBingBeside: [
    'Die ersten Zahlen stehen schon in der Übersicht, neben Google.',
    'The first numbers are in the overview already, next to Google.',
  ],
  gsBingSoon: [
    'Die ersten Zahlen kommen gerade. Du findest sie in der Übersicht, neben Google.',
    'The first numbers are arriving. You find them in the overview, next to Google.',
  ],

  // Umami, Plausible, Matomo and Cloudflare
  gsWhere: ['Wo läuft {name}?', 'Where does {name} run?'],
  gsWhereWhy: ['Davon hängt ab, wie wir uns anmelden.', 'It decides how we sign in.'],
  gsWhereAddress: [
    'Wir brauchen die Adresse, unter der du dich dort anmeldest.',
    'We need the address where you sign in.',
  ],
  gsOwnServer: ['Auf eigenem Server', 'On your own server'],
  gsOwnServerNote: ['Unter eurer Adresse', 'At your own address'],
  gsExisting: ['Vorhandene Website verbinden', 'Connect an existing website'],
  gsExistingWhy: ['Der bisherige Verlauf bleibt erhalten.', 'Your existing history stays available.'],
  gsHere: ['Vom Betreiber eingerichtet', 'Set up by the operator'],
  gsHereNote: ['Du brauchst keine eigenen Zugangsdaten.', 'You don’t need your own credentials.'],
  gsAddress: ['Adresse', 'Address'],
  gsAddressHint: ['Die Adresse beginnt mit https://.', 'The address starts with https://.'],
  gsAddressOdd: [
    'So geht die Adresse nicht. Kopiere sie aus dem Browser, ohne den Teil nach dem Fragezeichen.',
    'This address does not work. Copy it from the browser, without the part after the question mark.',
  ],
  gsKey: ['Schlüssel', 'Key'],
  gsToken: ['Token', 'Token'],
  gsAccountId: ['Konto-ID', 'Account ID'],
  gsManyAccounts: [
    'Mehrere Konten bei Cloudflare? [more|Konto-ID angeben]',
    'Several Cloudflare accounts? [more|Enter the account ID]',
  ],
  gsKeyTitle: ['Schlüssel von {name} einfügen', 'Paste the key from {name}'],
  gsTokenTitle: ['Token von {name} einfügen', 'Paste the token from {name}'],
  gsLoginTitle: ['Zugang zu {name} einfügen', 'Paste the login for {name}'],
  gsEncrypted: [
    'Wir speichern ihn verschlüsselt und lesen nur.',
    'We store it encrypted and only read.',
  ],
  gsCopyOnce: [
    'Kopiere ihn gleich, er erscheint nur einmal.',
    'Copy it right away, it is shown only once.',
  ],
  gsCopyAgain: ['Kopiere ihn noch einmal vollständig.', 'Copy it once more in full.'],
  gsLoginTake: ['Nimm einen Nutzer, der {domain} sehen darf.', 'Use a user who may see {domain}.'],
  gsLoginRight: ['Die Rolle *View only* reicht.', 'The role *View only* is enough.'],
  gsReader: ['crawlfoundry', 'crawlfoundry'],
  gsUmamiPlace: [
    'Klick auf dein Profil, dann *Settings*, *API keys*.',
    'Click your profile, then *Settings*, *API keys*.',
  ],
  gsUmamiKey: ['Klick auf *Create key* und kopiere ihn.', 'Click *Create key* and copy it.'],
  gsPlausibleKey: [
    'Klick auf *New API Key* und wähle *Stats API*.',
    'Click *New API Key* and choose *Stats API*.',
  ],
  gsMatomoToken: ['Klick unten auf *Create new token*.', 'Click *Create new token* at the bottom.'],
  gsCloudflareWhy: [
    'Das nötige Recht ist auf der Seite schon ausgewählt.',
    'The right it needs is already chosen on that page.',
  ],
  gsCloudflareToken: [
    'Klick auf *Continue to summary*, dann *Create Token*.',
    'Click *Continue to summary*, then *Create Token*.',
  ],
  gsKeyOdd: ['Der Zugang ist unvollständig.', 'The access is incomplete.'],
  gsKeyWrong: ['{name} lehnt den Zugang ab.', '{name} refuses the access.'],
  gsPlausibleFix: [
    'Der Schlüssel muss die Art *Stats API* haben.',
    'The key must be of the type *Stats API*.',
  ],
  gsMatomoFix: ['Der Nutzer braucht Leserecht für {domain}.', 'The user needs view access to {domain}.'],
  gsCloudflareFix: [
    'Der Token braucht das Recht *Account Analytics*, *Read*.',
    'The token needs the right *Account Analytics*, *Read*.',
  ],
  gsLoginWrong: ['Benutzername oder Passwort stimmt nicht.', 'The username or password is wrong.'],
  gsLoginFix: ['Melde dich zur Probe direkt bei {name} an.', 'Try to sign in at {name} directly.'],
  gsAddressSilent: ['Unter dieser Adresse antwortet nichts.', 'Nothing answers at this address.'],
  gsAddressFix: ['Prüfe die Adresse im Schritt davor.', 'Check the address one page back.'],
  gsOtherThere: [
    'Unter dieser Adresse antwortet nicht {name}.',
    'It is not {name} that answers at this address.',
  ],
  gsSilent: ['{name} antwortet gerade nicht.', '{name} does not answer right now.'],
  gsSoon: ['Versuche es in ein paar Minuten noch einmal.', 'Try again in a few minutes.'],
  gsMissing: ['{domain} gibt es dort nicht.', '{domain} is not there.'],
  gsMissingFix: [
    'Lege sie bei {name} an oder nimm einen Zugang, der sie sehen darf.',
    'Add it at {name} or use an access that may see it.',
  ],
  gsSeveral: [
    '{count, plural, one {Ein Eintrag passt.} other {# Einträge passen. Du wählst gleich einen aus.}}',
    '{count, plural, one {One entry matches.} other {# entries match. You choose one next.}}',
  ],
  gsWhich: ['Welcher Eintrag zählt?', 'Which entry counts?'],
  gsWhichWhy: ['Bei {name} passen mehrere zu {domain}.', 'Several at {name} match {domain}.'],

  // Who counts the visitors
  gsVisitorsName: ['Besucher', 'Visitors'],
  gsWhoCounts: ['Wer zählt deine Besucher?', 'Who counts your visitors?'],
  gsWhoCountsWhy: [
    'Wenn du auf {domain} bereits Besucher zählst, verbinde den bisherigen Dienst.',
    'If you already count visitors on {domain}, connect the service you use.',
  ],
  gsConnectTracking: ['Über Connect messen', 'Measure with Connect'],
  gsConnectStore: ['Speicherort {location} · {origin}', 'Data location {location} · {origin}'],
  gsConnectStartFailed: [
    'Connect konnte die Messung nicht starten',
    'Connect could not start measurement',
  ],
  gsConnectInactive: ['Connect liefert keine neuen Daten', 'Connect is not sending new data'],
  gsConnectInactiveWhy: [
    'Prüfe Kopplung und Freigabe. Wurde eine davon aufgehoben, bleibt der Verlauf lokal erhalten. Für einen Neustart musst du die alte Quelle trennen. Dabei löschst du ihren lokalen Verlauf. Richte dann die Messung neu ein und ersetze das Skript.',
    'Check the pairing and access for this organization. If either ended, your history stays on your server. To start over, disconnect the old source. This deletes its local history. Set up measurement again and replace the script.',
  ],
  gsConnectDrop: [
    'Du löschst die lokalen Auswertungen für {domain}. Sobald die Trennung bei Connect ankommt, stoppt die Messung. Connect löscht die Klick- und Scrollzahlen und entfernt anschließend die Besuchsdaten dieser Quelle.',
    'This deletes local reports for {domain}. Once Connect receives the disconnect request, measurement stops. Connect deletes click and scroll counts and then removes visitor data for this source.',
  ],
  gsConnectRemoveTag: [
    'Entferne das Skript sofort von der Website. Ist Connect gerade nicht erreichbar, kann die Messung bis zum nächsten erfolgreichen Kontakt weiterlaufen.',
    'Remove the script from your website now. If Connect is unreachable, measurement may continue until the next successful contact.',
  ],
  gsTrackerContact: [
    'Schon beim Laden des Skripts erhält der Messserver die IP-Adresse und Browserdaten. Soll er erst nach Zustimmung kontaktiert werden, lass das Banner das Skript erst dann laden. „defer“ verschiebt nur die Ausführung.',
    'The measurement server receives the IP address and browser information when the script loads. To avoid any contact before consent, have the banner load the script only after consent. “defer” only delays execution.',
  ],
  gsTrackerScope: [
    'Die Zustimmung aktiviert alle Messungen gemeinsam. Dazu gehören Seitenaufrufe mit Seitenpfad, Herkunft und Browsersprache, Klickziele und Klickbereiche, Scrolltiefe und Leistungsdaten wie Ladezeiten.',
    'Consent enables all measurements together. These include page views with page paths, referral sources and browser languages, click targets and areas, scroll depth and performance data such as load times.',
  ],
  gsConnectConsent: [
    'Führe beide Zeilen auf jeder Seite erst bei gültiger Zustimmung aus, auch bei gespeicherter Einwilligung. Die erste Zeile hält die Entscheidung fest, falls das Banner vor dem Skript lädt.',
    'Run both lines on every page only once you have valid consent, including saved consent. The first line keeps the decision available if the banner loads before the script.',
  ],
  gsConnectWithdraw: [
    'Beim Widerruf muss dein Banner diese beiden Zeilen in allen offenen Tabs der Website ausführen.',
    'When consent is withdrawn, your banner must run both lines in every open tab of the website.',
  ],
  gsCopyConsent: ['Code für Zustimmung kopieren', 'Copy consent code'],
  gsCopyWithdrawal: ['Code für Widerruf kopieren', 'Copy withdrawal code'],
  gsTrackerRecheck: [
    'Lass das Banner bei „pageshow“ und beim Wechsel zurück in einen Tab die Entscheidung erneut prüfen. Führe bei fehlender oder abgelaufener Zustimmung den Code für den Widerruf aus.',
    'Have the banner recheck consent on “pageshow” and when a visitor returns to a tab. Run the withdrawal code if consent is missing or has expired.',
  ],
  gsConnectLimit: [
    'Für Klicks und Scrolltiefe zählt Connect pro Website und UTC-Tag bis zu 50.000 Kombinationen aus Seite, Ereignis und Ziel. Danach fehlen neue Kombinationen in der Auswertung. Bestehende Zähler laufen weiter.',
    'For clicks and scroll depth, Connect counts up to 50,000 combinations of page, event and target per website per UTC day. After that, new combinations are missing from the report. Existing counts still increase.',
  ],
  gsConnectVerifyWait: ['In {seconds, number} s prüfen', 'Check in {seconds, number} s'],
  gsConnectWhy: [
    'Beim Laden des Skripts erhält Connect IP-Adresse und Browserdaten. Nach Zustimmung speichert Connect Seitenaufrufe, Klicks und Scrolltiefe von {domain} sowie Seitenpfade, Herkunft, Sprache und Leistungsdaten. Deine Installation ruft die Berichte ab.',
    'Connect receives the IP address and browser information when the script loads. With consent, it stores page views, clicks and scroll depth for {domain}, along with page paths, referral sources, language and performance data. Your installation retrieves the reports.',
  ],
  gsOtherOptions: ['Andere Optionen', 'Other options'],
  gsOwnHint: ['Lokal · Für öffentliche Websites mit HTTPS', 'Local · Use HTTPS for public websites'],
  gsGoogleHint: ['Mit deinem Google-Konto', 'With your Google account'],
  gsMatomoHint: ['Mit einem Token', 'With a token'],
  gsPlausibleHint: ['Mit einem Schlüssel', 'With a key'],
  gsCloudflareHint: ['Mit einem Token', 'With a token'],
  gsUmamiHint: ['Mit Schlüssel oder Anmeldung', 'With a key or a login'],
  gsOwnCounts: ['Crawl Foundry zählt deine Besucher', 'Crawl Foundry counts your visitors'],
  gsOwnCountsWhy: ['Der Code auf {domain} meldet sich.', 'The code on {domain} reports in.'],
  gsOwnWaits: ['Es fehlt noch der erste Besuch', 'The first visit is still missing'],
  gsOwnWaitsWhy: [
    'Der Code auf {domain} hat sich noch nicht gemeldet.',
    'The code on {domain} has not reported in yet.',
  ],
  gsShowCode: ['Code ansehen', 'Show the code'],

  // Which website
  gsWhichSite: ['Welche Website?', 'Which website?'],
  gsWhichOpen: ['Hier fehlt {name} noch.', '{name} is still missing here.'],
  gsWhichBroken: ['Hier liefert {name} gerade nichts.', '{name} delivers nothing here right now.'],
  gsFindSite: ['Website suchen', 'Find a website'],
  gsNoSite: ['Keine Website passt dazu.', 'No website matches.'],
  gsAllLinked: ['Überall verbunden', 'Connected everywhere'],
  gsAllLinkedWhy: [
    '{name} fehlt auf keiner deiner Websites.',
    '{name} is missing on none of your websites.',
  ],
  gsAllFine: ['Alles läuft', 'Everything works'],
  gsAllFineWhy: ['{name} liefert auf allen Websites.', '{name} delivers on all websites.'],
} as const satisfies Record<string, readonly [string, string]>
