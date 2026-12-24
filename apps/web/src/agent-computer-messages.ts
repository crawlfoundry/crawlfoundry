// The own computer as the place where the agents work.
export const agentComputerMessages = {
  pcProgram: ['Welches KI-Programm nutzt du?', 'Which AI program do you use?'],
  pcByKey: ['Von {maker}. Mit deinem API-Schlüssel.', 'By {maker}. With your API key.'],
  pcByPlan: [
    'Von {maker}. Mit deinem API-Schlüssel oder deinem Abo (Vorschau).',
    'By {maker}. With your API key or your subscription (preview).',
  ],
  pcPreviewOff: [
    'Die Anmeldung mit einem Abo ist eine Vorschau und hier noch ausgeschaltet.',
    'Signing in with a subscription is a preview and still switched off here.',
  ],
  pcSafe: [
    'Du meldest dich direkt bei {maker} an. Crawl Foundry sieht deine Zugangsdaten nicht.',
    'You sign in directly with {maker}. Crawl Foundry never sees your credentials.',
  ],
  pcConnect: ['Computer verbinden', 'Connect computer'],
  pcManage: ['Computer verwalten', 'Manage computer'],
  pcTitle: ['Dein Computer', 'Your computer'],
  pcAskAdmin: [
    'Noch ist kein Computer verbunden. Das kann eine Person übernehmen, die eure Agenten verwaltet.',
    'No computer is connected yet. Someone who manages your agents can do that.',
  ],

  // Connecting
  pcOpenTerminal: [
    'Öffne das Terminal, unter Windows PowerShell, und füge diesen Befehl ein.',
    'Open the terminal, on Windows PowerShell, and paste this command.',
  ],
  pcValidUntil: ['Gilt bis {time} Uhr, nur einmal', 'Valid until {time}, only once'],
  pcCopy: ['Kopieren', 'Copy'],
  pcCopyFailed: [
    'Kopieren hat nicht geklappt. Markiere den Befehl und kopiere ihn von Hand.',
    'Copying did not work. Select the command and copy it by hand.',
  ],
  pcDocker: ['Docker muss auf dem Computer laufen.', 'Docker must be running on the computer.'],
  pcGetDocker: ['Docker laden', 'Get Docker'],
  pcPreparing: ['Befehl wird erstellt', 'Creating the command'],
  pcExpired: ['Der Code ist abgelaufen', 'The code has expired'],
  pcExpiredHint: ['Er gilt 15 Minuten und nur einmal.', 'It is valid for 15 minutes and only once.'],
  pcNewCommand: ['Neuen Befehl zeigen', 'Show a new command'],
  pcLater: ['Später', 'Later'],
  pcDone: ['Fertig', 'Done'],
  pcLinked: ['Computer verbunden', 'Computer connected'],
  pcLinkedWait: ['Wartet auf den Befehl', 'Waits for the command'],
  pcLoad: ['{program} laden', 'Load {program}'],
  pcLoaded: ['{program} {version} geladen und geprüft', '{program} {version} loaded and verified'],
  pcLoadWait: ['Lädt direkt von {maker}', 'Loading directly from {maker}'],
  pcSignIn: ['Bei {maker} anmelden', 'Sign in to {maker}'],
  pcSignedIn: ['Bei {maker} angemeldet', 'Signed in to {maker}'],
  pcSignInWait: ['Mach im Terminal weiter', 'Continue in the terminal'],
  pcConnected: ['Dein Computer ist verbunden', 'Your computer is connected'],
  pcConnectedHint: [
    '{program} {version} ist bereit für dein Team.',
    '{program} {version} is ready for your team.',
  ],

  // State
  pcUnsuited: [
    '{count, plural, one {Ein Agent hat} other {# Agenten haben}} ein festes Modell, das es hier nicht gibt. Damit startet nichts. Wähle „Automatisch“.',
    '{count, plural, one {One agent has} other {# agents have}} a fixed model that is not available here and will not start. Choose “Automatic” instead.',
  ],
  pcReady: ['Bereit', 'Ready'],
  pcWorking: ['Arbeitet gerade', 'Working'],
  pcLoading: ['{program} wird geladen', 'Loading {program}'],
  pcSignedOut: ['Bei {maker} nicht angemeldet', 'Not signed in to {maker}'],
  pcLimit: ['Limit erreicht', 'Limit reached'],
  pcOutdated: ['Version zu alt', 'Version too old'],
  pcBlocked: ['Zum Schutz gestoppt', 'Stopped for protection'],
  pcPreview: ['Abo noch nicht freigeschaltet', 'Subscription not enabled yet'],
  pcBroken: ['{program} startet nicht', '{program} does not start'],
  pcSilent: ['Meldet sich nicht', 'Not responding'],
  pcMissing: ['Noch nicht verbunden', 'Not connected yet'],
  pcWindows: ['Windows-Computer', 'Windows computer'],
  pcMac: ['Mac', 'Mac'],
  pcLinux: ['Linux-Computer', 'Linux computer'],
  pcComputer: ['Computer', 'Computer'],
  pcProgramRow: ['Programm', 'Program'],
  pcSignInRow: ['Anmeldung', 'Sign-in'],
  pcModels: ['Modelle', 'Models'],
  pcSeen: ['Zuletzt gesehen', 'Last seen'],
  pcOwner: ['Verbunden von', 'Connected by'],
  pcMe: ['Dir', 'You'],
  pcKey: ['Mit API-Schlüssel', 'With an API key'],
  pcPlan: ['Mit Abo (Vorschau)', 'With a subscription (preview)'],
  pcOther: ['Andere Anmeldeart', 'Another sign-in method'],
  pcNone: ['Keine', 'None'],
  pcAuto: ['{program} wählt selbst', '{program} chooses'],

  // Problems, each with one next step
  pcSignedOutTitle: [
    'Du bist bei {maker} nicht mehr angemeldet',
    'You are no longer signed in to {maker}',
  ],
  pcSignedOutHint: [
    'Dein Team wartet, bis du dich auf deinem Computer neu anmeldest.',
    'Your team waits until you sign in again on your computer.',
  ],
  pcLimitTitle: ['Dein Limit bei {maker} ist erreicht', 'Your limit at {maker} is reached'],
  pcLimitUntil: [
    'Dein Team macht von selbst weiter: {time}.',
    'Your team continues on its own: {time}.',
  ],
  pcLimitHint: [
    'Dein Team macht von selbst weiter, sobald {maker} wieder antwortet.',
    'Your team continues on its own as soon as {maker} answers again.',
  ],
  pcOutdatedTitle: [
    'Das Paket auf deinem Computer ist zu alt',
    'The package on your computer is too old',
  ],
  pcOutdatedHint: [
    'Aktualisiere es mit einem Befehl. Deine Anmeldung bleibt erhalten.',
    'Update it with one command. You stay signed in.',
  ],
  pcBlockedTitle: [
    'Ein Lauf wurde zum Schutz deiner Anmeldung gestoppt',
    'A run was stopped to protect your sign-in',
  ],
  pcBlockedHint: [
    'Das KI-Programm wollte Werkzeuge nutzen, die nicht erlaubt sind. Melde dich auf dem Computer neu an, dann arbeitet dein Team weiter.',
    'The AI program tried to use tools that are not allowed. Sign in again on the computer and your team continues.',
  ],
  pcPreviewTitle: [
    'Dein Abo ist hier noch nicht freigeschaltet',
    'Your subscription is not enabled here yet',
  ],
  pcPreviewHint: [
    'Melde dich mit einem API-Schlüssel an, dann kann dein Team arbeiten.',
    'Sign in with an API key so your team can work.',
  ],
  pcBrokenTitle: [
    '{program} startet auf deinem Computer nicht',
    '{program} does not start on your computer',
  ],
  pcBrokenHint: [
    'Richte es mit einem Befehl neu ein. Deine Verbindung bleibt erhalten.',
    'Set it up again with one command. Your connection stays.',
  ],
  pcSilentTitle: ['Dein Computer meldet sich nicht', 'Your computer is not responding'],
  pcSilentHint: [
    'Zuletzt gesehen: {time}. Schalte ihn ein und starte Docker, dann verbindet er sich von selbst.',
    'Last seen: {time}. Switch it on and start Docker, then it reconnects on its own.',
  ],
  pcSignInAgain: ['Neu anmelden', 'Sign in again'],
  pcUpdate: ['Aktualisieren', 'Update'],
  pcRepair: ['Neu einrichten', 'Set up again'],
  pcCheck: ['Computer prüfen', 'Check computer'],
  pcRunThere: [
    'Füge diesen Befehl auf deinem Computer im Terminal ein.',
    'Paste this command into the terminal on your computer.',
  ],
  pcRunThese: [
    'Diese Befehle fügst du auf deinem Computer im Terminal ein. Deine Verbindung bleibt erhalten.',
    'Paste these commands into the terminal on your computer. Your connection stays.',
  ],
  pcStillSilent: [
    'Meldet er sich trotzdem nicht, füge dort diesen Befehl ein.',
    'If it still does not respond, paste this command there.',
  ],
  pcStart: ['Neu starten', 'Restart'],

  // Why a run on the own computer ended, each with one next step
  pcRunSignedOut: [
    'Beim KI-Anbieter abgemeldet. Melde dich auf dem Computer neu an.',
    'Signed out at the AI provider. Sign in again on the computer.',
  ],
  pcRunLimit: [
    'Limit beim KI-Anbieter erreicht. Es geht von selbst weiter, sobald er wieder antwortet.',
    'Limit at the AI provider reached. It continues on its own once the provider answers again.',
  ],
  pcRunOutdated: [
    'Das Paket auf dem Computer ist zu alt. Aktualisiere es im Reiter „Agenten“.',
    'The package on the computer is too old. Update it on the “Agents” tab.',
  ],
  pcRunBlocked: [
    'Zum Schutz deiner Anmeldung gestoppt. Prüf die Aufgabe, bevor du sie noch einmal vergibst.',
    'Stopped to protect your sign-in. Check the task before you assign it again.',
  ],
  pcRunPreview: [
    'Das Abo ist hier nicht freigeschaltet. Melde dich mit einem API-Schlüssel an.',
    'The subscription is not enabled here. Sign in with an API key.',
  ],
  pcRunLost: [
    'Der Computer war nicht erreichbar. Schalte ihn ein und starte Docker.',
    'The computer could not be reached. Switch it on and start Docker.',
  ],
  pcRunError: [
    'Das KI-Programm brach ab. Passiert das öfter, richte es im Reiter „Agenten“ neu ein.',
    'The AI program stopped. If this keeps happening, set it up again on the “Agents” tab.',
  ],

  // Removing
  pcRemove: ['Entfernen', 'Remove'],
  pcRemoveTitle: ['Computer entfernen', 'Remove computer'],
  pcRemoveHint: [
    'Die Verbindung endet sofort. Ein laufender Auftrag wird abgebrochen.',
    'The connection ends immediately. A running job is cancelled.',
  ],
  pcRemoveThere: ['Danach auf deinem Computer alles löschen', 'Then delete everything on your computer'],
  pcRemoveNote: [
    'Der Befehl löscht Programm, Verbindung und Anmeldung. Einen API-Schlüssel kannst du zusätzlich bei {maker} sperren.',
    'The command deletes the program, connection and sign-in. You can also revoke an API key at {maker}.',
  ],
  pcRemoved: ['Die Verbindung ist getrennt', 'The connection has ended'],
  pcDisconnect: ['Verbindung trennen', 'Disconnect'],
} as const
