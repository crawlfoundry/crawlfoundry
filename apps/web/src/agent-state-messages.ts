// Why an agent cannot work, in the same words everywhere (agent-reasons.ts).
// Titles stand alone and end without a full stop.
export const agentStateMessages = {
  awNoAgent: ['Du hast noch kein Agententeam', 'You have no agent team yet'],
  awNoMatch: [
    'In deinem Team fehlt ein Agent für diese Aufgabe',
    'Your team has no agent for this task',
  ],
  awModelMissing: ['Das gewählte KI-Modell gibt es nicht mehr', 'The chosen AI model no longer exists'],
  awModelBlocked: ['Das gewählte KI-Modell ist hier gesperrt', 'The chosen AI model is blocked here'],
  awTooExpensive: [
    'Das gewählte KI-Modell ist teurer als erlaubt',
    'The chosen AI model costs more than allowed',
  ],
  awOtherModel: ['Modell wechseln', 'Change model'],
  awDeviceNever: ['Dein Computer ist noch nicht verbunden', 'Your computer is not connected yet'],
  awDeviceNeverHint: ['Dein Team soll dort arbeiten.', 'Your team is meant to work there.'],
  awDeviceSilentHow: ['Schalte ihn ein und starte Docker.', 'Turn it on and start Docker.'],
  awSignInKey: ['Mit Schlüssel anmelden', 'Sign in with a key'],
  awDeviceUnsuited: [
    'Das gewählte KI-Modell gibt es auf deinem Computer nicht',
    'The chosen AI model is not available on your computer',
  ],
  awPaused: ['{agent} ist pausiert', '{agent} is paused'],
  awAgentBudget: ['{agent} hat das Monatsbudget aufgebraucht', '{agent} has used up the monthly budget'],
  awAgentBudgetHow: [
    'Mit einem höheren Budget geht es sofort weiter.',
    'It goes on at once with a higher budget.',
  ],
  awBudgetPause: ['Budget erreicht, startet am {day} wieder', 'Budget reached, starts again on {day}'],
  awChangeBudget: ['Budget ändern', 'Change budget'],
  awNothingToDo: ['Gerade ist keine passende Aufgabe offen', 'No suitable task is open right now'],
  awNewTask: ['Vorschläge ansehen', 'See suggestions'],
  awReview: ['Der Agent wartet auf deine Antwort', 'The agent is waiting for your answer'],
  awCheckResult: ['Ergebnis prüfen', 'Check result'],
  awDeferred: ['Diese Aufgabe ist zurückgestellt', 'This task is put off'],
  awRestore: ['Zurückholen', 'Bring back'],
  awTaskRemoved: [
    'Diese Aufgabe wurde inzwischen erledigt oder entfernt',
    'This task has been finished or removed in the meantime',
  ],
  awToPlan: ['Zum Plan', 'To the plan'],
  awPreviewOutdated: ['Preis oder Aufgabe haben sich geändert', 'The price or the task changed'],
  awNewPrice: ['Neuen Preis ansehen', 'See new price'],
  awPreviewExpired: ['Die Preisanzeige ist abgelaufen', 'The shown price has expired'],
  awReloadPrice: ['Preis neu laden', 'Reload price'],
  awRepository: ['Die Verbindung zu GitHub hat sich geändert', 'The connection to GitHub has changed'],
  awOff: ['Der Zeitplan ist aus', 'The schedule is off'],
  awOffHint: [
    'Agenten starten nur, wenn du sie selbst startest.',
    'Agents only start when you start them yourself.',
  ],
  awSwitchOn: ['Zeitplan einschalten', 'Turn on schedule'],
  awChanged: [
    'Tempo, Budget oder Zahlung haben sich geändert',
    'The pace, the budget or the payment changed',
  ],
  awConfirmAgain: ['Neu bestätigen', 'Confirm again'],
  awStopped: ['Der Lauf wurde gestoppt', 'The run was stopped'],
  awStartAgain: ['Erneut starten', 'Start again'],
  awRunBudget: [
    'Der Agent hat den Höchstbetrag für diesen Lauf erreicht',
    'The agent reached the maximum amount for this run',
  ],
  awTimeLimit: ['Die Aufgabe war zu groß für einen Lauf', 'The task was too large for one run'],
  awTimeLimitHow: ['Grenze sie mit einer Anweisung ein.', 'Narrow it down with an instruction.'],
  awInstruct: ['Anweisung ergänzen', 'Add instruction'],
  awModule: [
    'Agenten sind für diese Organisation ausgeschaltet',
    'Agents are turned off for this organization',
  ],
  awModules: ['Module öffnen', 'Open modules'],
  awStartForbidden: [
    'Du darfst auf dieser Website keine Agenten starten',
    'You may not start agents on this website',
  ],
  awCostsForbidden: [
    'Mit deiner Rolle kannst du keine Kosten freigeben',
    'Your role cannot approve costs',
  ],
  awArchived: ['Diese Website ist archiviert', 'This website is archived'],
  awUnarchive: ['Website zurückholen', 'Restore website'],
  awOperatorOwner: [
    'Der Betreiber ist in dieser Organisation kein Inhaber',
    'The operator is not an owner of this organization',
  ],
  awOperatorOwnerHint: [
    'Er braucht die Rolle Inhaber mit Zugriff auf alle Websites.',
    'They need the owner role with access to all websites.',
  ],
  awStorage: [
    'Das gewählte KI-Modell speichert neuerdings Eingaben',
    'The chosen AI model now stores inputs',
  ],
  awCheckStorage: ['Speicherung prüfen', 'Check storage'],
  awNoModel: [
    'Von den erlaubten KI-Modellen passt keines zu diesem Agenten',
    'None of the allowed AI models suits this agent',
  ],
  awChooseModels: ['Modelle auswählen', 'Choose models'],
  awConnectBalance: [
    'Das Guthaben bei Connect reicht nicht für einen Lauf',
    'The Connect balance does not cover a run',
  ],
  awCheckBalance: ['Guthaben prüfen', 'Check balance'],
  awWallet: [
    'Das Guthaben deiner Organisation reicht nicht für einen Lauf',
    'The balance of your organization does not cover a run',
  ],
  awTopUp: ['Guthaben aufladen', 'Top up balance'],
  awSiteCap: [
    'Die monatliche Kostengrenze dieser Website ist erreicht',
    'This website has reached its monthly cost limit',
  ],
  awChangeLimit: ['Grenze ändern', 'Change limit'],
  awOrgLimit: [
    'Die Ausgabengrenze deiner Organisation ist erreicht',
    'Your organization has reached its spending limit',
  ],
  awOrgLimitHow: ['Prüfe die Tagesgrenze unter „Guthaben“.', 'Check the daily limit under Balance.'],
  awCheckLimit: ['Grenze prüfen', 'Check limit'],
  awSpending: ['Dein Betrag für diesen Monat reicht nicht', 'Your amount for this month is not enough'],
  awAskMore: ['Mehr anfragen', 'Request more'],
  awApprover: ['Der Zeitplan braucht eine neue Bestätigung', 'The schedule needs a new confirmation'],
  awApproverHint: [
    'Wer ihn bestätigt hat, darf das nicht mehr.',
    'Whoever confirmed it may no longer do so.',
  ],
  awTakeOver: ['Zeitplan übernehmen', 'Take over schedule'],
  awInstallationOff: [
    'Agenten sind auf dieser Installation ausgeschaltet',
    'Agents are turned off on this installation',
  ],
  awInstallationPaused: ['Diese Installation ist angehalten', 'This installation is on hold'],
  awSystem: ['Systemstatus öffnen', 'Open system status'],
  awKeyMissing: ['Es ist noch kein KI-Zugang hinterlegt', 'No AI access is stored yet'],
  awSetUpKey: ['KI-Zugang einrichten', 'Set up AI access'],
  awKeyUntested: ['Die Prüfung des KI-Zugangs steht noch aus', 'The AI access has not been checked yet'],
  awCheckKey: ['KI-Zugang prüfen', 'Check AI access'],
  awProviderAccess: ['Der KI-Anbieter lehnt den Zugang ab', 'The AI provider refuses the access'],
  awProviderAccessHow: [
    'Prüfe Zugang und Freigaben beim Anbieter.',
    'Check the access and its permissions at the provider.',
  ],
  awProviderBalance: [
    'Das Guthaben beim KI-Anbieter ist aufgebraucht',
    'The balance at the AI provider is used up',
  ],
  awProviderLimit: [
    'Die Monatsgrenze beim KI-Anbieter ist erreicht',
    'The monthly limit at the AI provider is reached',
  ],
  awKeyLimit: [
    'Die Monatsgrenze für den KI-Zugang ist erreicht',
    'The monthly limit for the AI access is reached',
  ],
  awKeyLimitHint: [
    'Am Monatsersten geht es von allein weiter.',
    'It goes on by itself on the first of the month.',
  ],
  awWalletInUse: [
    'Diese Organisation rechnet über Guthaben ab',
    'This organization pays from a balance',
  ],
  awWalletInUseHint: [
    'Der eigene KI-Zugang ist dafür nicht freigegeben.',
    'The own AI access is not released for that.',
  ],
  awBilling: ['Abrechnung ansehen', 'See billing'],
  awRateMissing: ['Zum KI-Zugang fehlt der Wechselkurs', 'The AI access lacks the exchange rate'],
  awLimitMissing: ['Zum KI-Zugang fehlt die Monatsgrenze', 'The AI access lacks the monthly limit'],
  awSettingsInvalid: [
    'Die Angaben zum KI-Zugang sind unvollständig',
    'The details of the AI access are incomplete',
  ],
  awComplete: ['Angaben ergänzen', 'Complete details'],
  awPriceChanged: [
    'Der Preis des KI-Modells hat sich geändert und braucht eine neue Freigabe',
    'The price of the AI model changed and needs a new approval',
  ],
  aiModelPriceChanged: [
    'Der Preis dieses Modells hat sich geändert.',
    'The price of this model has changed.',
  ],
  aiModelPrice: [
    'Der Preis dieses Modells hat sich geändert. Nichts wurde berechnet.',
    'The price of this model has changed. Nothing was charged.',
  ],
  aiModelPriceNext: [
    'Prüfe den neuen Preis, bevor du fortfährst.',
    'Check the new price before you continue.',
  ],
  aiPricePreview: ['Neuen Preis ansehen', 'View new price'],
  awCheckPrice: ['Preis prüfen', 'Check price'],
  awServiceNever: [
    'Der Agentendienst ist noch nicht eingerichtet',
    'The agent service is not set up yet',
  ],
  awServiceKey: [
    'Der Agentendienst kann den KI-Schlüssel nicht lesen',
    'The agent service cannot read the AI key',
  ],
  awServiceKeyHow: [
    'Speichere ihn neu und starte den Dienst danach neu.',
    'Save it again and restart the service afterwards.',
  ],
  awSaveKey: ['Schlüssel neu speichern', 'Save key again'],
  awOtherPlace: ['Arbeitsort ändern', 'Change workplace'],
  awNotBound: [
    'Diese Installation ist noch nicht mit Connect verbunden',
    'This installation is not connected to Connect yet',
  ],
  awConnect: ['Connect verbinden', 'Set up Connect'],
  awNotPaired: [
    'Connect ist dieser Organisation noch nicht zugeordnet',
    'Connect is not assigned to this organization yet',
  ],
  awPair: ['Organisation zuordnen', 'Assign organization'],
  awPairingExpired: [
    'Die Verbindung mit Connect ist abgelaufen',
    'The connection to Connect has expired',
  ],
  awRenew: ['Verbindung erneuern', 'Renew connection'],
  awPayer: [
    'Der KI-Zugang dieser Installation ist gerade nicht bereit',
    'The AI access of this installation is not ready right now',
  ],
  awUnknown: [
    'Bei einem Lauf ist unklar, ob er berechnet wurde',
    'It is unclear whether one run was charged',
  ],
  awUnknownHint: [
    'Bis das geklärt ist, bleibt sein Betrag reserviert.',
    'Its amount stays reserved until this is settled.',
  ],
  awSeeRuns: ['Läufe ansehen', 'See runs'],

  // These go on by themselves. The second line says when.
  awSoonThen: [
    'In einigen Minuten kannst du es noch einmal versuchen.',
    'You can try again in a few minutes.',
  ],
  awCatalog: ['Die Liste der KI-Modelle wird noch geladen', 'The list of AI models is still loading'],
  awCatalogThen: ['Das dauert höchstens eine Stunde.', 'This takes an hour at most.'],
  awProviderBusy: ['Der KI-Anbieter ist gerade ausgelastet', 'The AI provider is busy right now'],
  awModelSilent: ['Das KI-Modell antwortet gerade nicht', 'The AI model does not answer right now'],
  awModelSilentThen: [
    'Versuche es später noch einmal oder nimm ein anderes Modell.',
    'Try again later or use another model.',
  ],
  awServiceBusy: ['Alle Plätze sind belegt', 'All places are taken'],
  awServiceBusyThen: [
    'Neue Aufträge starten, sobald ein Platz frei wird.',
    'New jobs start as soon as a place is free.',
  ],
  awWaiting: ['Der Auftrag wartet auf den Agentendienst', 'The job is waiting for the agent service'],
  awWaitingThen: [
    'Er startet, sobald der Dienst ihn abholt.',
    'It starts once the service picks it up.',
  ],
  awDeviceLoading: [
    'Dein Computer lädt noch das KI-Programm',
    'Your computer is still loading the AI program',
  ],
  awDeviceLoadingThen: ['Danach geht es von allein weiter.', 'It goes on by itself after that.'],
  awOwnComputer: ['Dein Team arbeitet auf deinem Computer', 'Your team works on your computer'],
  awOwnComputerThen: [
    'Es holt sich offene Aufgaben dort von allein ab.',
    'It picks up open tasks there by itself.',
  ],
  awCloudLater: [
    'Agentenläufe aus dem Guthaben sind gerade gesperrt',
    'Agent runs paid from your balance are currently unavailable',
  ],
  awCloudLaterThen: [
    'Versuche es später erneut. Dein Team bleibt gespeichert.',
    'Try again later. Your team stays saved.',
  ],
  awDayLimit: [
    'Die Tagesgrenze ist erreicht. Versuche es morgen erneut.',
    'The daily limit has been reached. Try again tomorrow.',
  ],
  awConnectLater: [
    'Agenten über Connect sind noch nicht freigeschaltet',
    'Agents through Connect are not available yet',
  ],
  awConnectLaterThen: [
    'Mit einem eigenen KI-Zugang kann dein Team schon jetzt arbeiten.',
    'With an own AI access your team can work already.',
  ],
  awRelay: ['Connect antwortet gerade nicht', 'Connect does not answer right now'],
  awReserved: [
    'Das restliche Budget ist für einen laufenden Auftrag reserviert',
    'The rest of the budget is reserved for a running job',
  ],
  awReservedThen: ['Nach diesem Auftrag geht es weiter.', 'It goes on after that job.'],
  awBusy: ['An dieser Aufgabe wird schon gearbeitet', 'This task is already being worked on'],
  awBusyThen: ['Das Ergebnis erscheint danach im Plan.', 'The result appears in the plan afterwards.'],
  awRefused: ['Der Start hat nicht geklappt', 'The start did not work'],
  awRefusedThen: [
    'Beim nächsten geplanten Start wird es erneut versucht.',
    'The next planned start tries again.',
  ],
  awNoReason: ['Der Grund ist nicht gespeichert.', 'The reason was not saved.'],
  awUnavailable: ['Der Server antwortet gerade nicht', 'The server does not answer right now'],

  // Who settles it.
  awByYou: ['Das kannst du selbst beheben.', 'You can fix this yourself.'],
  awByYouOperator: ['Das behebst du als Betreiber.', 'You fix this as the operator.'],
  awByTeam: [
    'Das behebt, wer euer Agententeam verwaltet.',
    'Whoever manages your agent team fixes this.',
  ],
  awByWork: [
    'Das behebt, wer auf dieser Website Agenten starten darf.',
    'Whoever may start agents on this website fixes this.',
  ],
  awByAdmin: [
    'Das behebt ein Inhaber oder Admin deiner Organisation.',
    'An owner or admin of your organization fixes this.',
  ],
  awByOperator: [
    'Das behebt der Betreiber dieser Installation.',
    'The operator of this installation fixes this.',
  ],
  awByCloud: ['Darum kümmert sich Crawl Foundry.', 'Crawl Foundry takes care of it.'],
  awLastSeen: ['Zuletzt gemeldet: {time}', 'Last response: {time}'],
  awThisAgent: ['Dieser Agent', 'This agent'],
  awYourProvider: ['deinem KI-Anbieter', 'your AI provider'],
  awYourProgram: ['Das KI-Programm', 'The AI program'],
  awReady: ['Einsatzbereit', 'Ready to work'],
  awHeld: ['Startet noch nicht', 'Does not start yet'],
  awByHand: ['Nur auf Knopfdruck', 'Only when you start it'],
  awRunId: ['Lauf {id}', 'Run {id}'],
  awGone: ['Das gibt es nicht mehr. Lade die Ansicht neu.', 'This no longer exists. Reload the view.'],
  awUnclear: ['Der Server hat den Start nicht bestätigt', 'The server did not confirm the start'],
  awUnclearHint: [
    'Vielleicht ist er schon angekommen. Noch einmal versuchen startet nichts doppelt.',
    'It may have arrived already. Trying again starts nothing twice.',
  ],
  awCapTitle: ['Kostengrenze dieser Website', 'Cost limit of this website'],
  awCapText: [
    'So viel dürfen alle Agenten auf dieser Website im Monat höchstens kosten.',
    'All agents together may cost at most this much per month on this website.',
  ],
  awCapField: ['Höchstens je Monat in Euro', 'Maximum per month in euros'],
  awCapNone: ['Ohne Grenze', 'No limit'],
} as const satisfies Record<string, readonly [string, string]>
