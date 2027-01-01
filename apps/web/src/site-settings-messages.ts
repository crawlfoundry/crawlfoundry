export const siteSettingsMessages = {
  ssPlaceFormat: [
    'Zum Messen brauchst du Ort, Region und Land, etwa Köln,Nordrhein-Westfalen,Deutschland.',
    'To measure rankings, enter the town, region and country, for example Munich,Bavaria,Germany.',
  ],
  // The defaults for new keywords, in the settings of a website.
  stSection: ['Keywords und Tracking', 'Keywords and tracking'],
  stTitle: ['Standard für neue Keywords', 'Defaults for new keywords'],
  stHint: [
    'Damit legst du neue Keywords an. Schon beobachtete bleiben, wie sie sind.',
    'New keywords start with these. Tracked keywords stay as they are.',
  ],
  stDevice: ['Gerät', 'Device'],
  stDeviceTip: [
    'Google zeigt am Smartphone oft andere Plätze. Beide Geräte messen heißt zwei Messungen je Keyword.',
    'Google often shows other rankings on phones. Both devices means two measurements per keyword.',
  ],
  stDeviceMore: [
    '{price} mehr je {count} Keywords als mit einem Gerät',
    '{price} more per {count} keywords than with one device',
  ],
  stDeviceBase: ['Eine Messung je Keyword und Gerät.', 'One measurement per keyword and device.'],
  stPlace: ['Ort', 'Location'],
  stPlaceTip: [
    'Leer heißt landesweit. Mit Ort misst du, was Menschen dort sehen.',
    'Empty means nationwide. With a location you measure what people there see.',
  ],
  stPlaceFormat: [
    'Ort, Region und Land, etwa Köln, Nordrhein-Westfalen, Deutschland. Leer heißt landesweit.',
    'Town, region and country, for example Munich, Bavaria, Germany. Empty means nationwide.',
  ],
  stDepthTip: [
    'So weit wird nach dir gesucht. Mehr Tiefe kostet je Messung mehr.',
    'How far down your website is searched for. More depth costs more per measurement.',
  ],
  stDepthMore: [
    '{price} mehr je {count} Keywords als Top 10',
    '{price} more per {count} keywords than top 10',
  ],
  stDepthBase: ['Mehr Tiefe kostet je Messung mehr.', 'More depth costs more per measurement.'],
  stDepthSame: ['Kostet so viel wie Top 10.', 'Costs the same as top 10.'],
  stWords: ['Ausschlusswörter', 'Excluded words'],
  stWordsTip: [
    'Keywords mit diesen Wörtern erscheinen nicht in der Recherche. Bis zu 100 Wörter.',
    'Keywords with these words do not appear in research. Up to 100 words.',
  ],
  stWordsAdd: ['Wort eingeben', 'Enter a word'],
  stWordsNone: ['Keine', 'None'],
  stWordsMore: ['{words} und {count} weitere', '{words} and {count} more'],
  stWordsCount: ['{count} von {limit} Wörtern', '{count} of {limit} words'],
  stWordDrop: ['{word} entfernen', 'Remove {word}'],
  stWordWrong: [
    '„{word}“ kann nie passen. Ein Wort braucht einen Buchstaben oder eine Zahl und höchstens 80 Zeichen.',
    '“{word}” can never match. A word needs a letter or a number and at most 80 characters.',
  ],
  stChanging: ['Die neuen Werte werden geladen', 'Loading the new values'],
  stChanged: [
    'Jemand hat diese Vorgaben inzwischen geändert. Deine Eingabe steht noch da.',
    'Someone changed these defaults in the meantime. Your input is still here.',
  ],
  stChangedNow: ['Gespeichert ist jetzt:', 'Saved now:'],
  ssSections: ['Bereiche der Einstellungen', 'Settings sections'],
  ssPersonal: ['Persönlich', 'Personal'],
  ssEditName: ['Name ändern', 'Change name'],
  ssPassword: ['Passwort', 'Password'],
  ssPasswordHint: ['Beim Ändern enden alle anderen Sitzungen.', 'Changing it ends all other sessions.'],
  ssCorrectDomain: ['Domain korrigieren', 'Correct domain'],
  ssCorrectHint: [
    'Wenn du die Domain korrigierst, verlieren verbundene Programme den Zugriff und die Kaufrechte für diese Website.',
    'Correcting the domain revokes access and spending permissions for connected programs on this website.',
  ],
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
