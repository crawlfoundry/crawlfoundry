// Finding questions, saving them in lists and watching questions of the keyword database.
export const visibilityFindMessages = {
  kfWatchedMode: ['Beobachtet {count}', 'Watched {count}'],
  kfFindMode: ['Finden', 'Find'],
  kfFindInstead: ['Fragen zu einem Thema finden', 'Find questions about a topic'],
  kfStart: ['Was fragen Menschen zu deinem Thema?', 'What do people ask about your topic?'],
  kfStartFine: [
    'Kostenlos. Was mehr kostet, wählst du danach selbst.',
    'Free. You choose afterwards what costs more.',
  ],
  kfTopic: ['Thema', 'Topic'],
  kfTopicHint: ['Thema, zum Beispiel Kran mieten', 'Topic, for example crane rental'],
  kfSearch: ['Fragen finden', 'Find questions'],
  kfEarlier: ['Frühere Suchen', 'Earlier searches'],
  kfCollecting: ['Fragen werden gesucht', 'Looking for questions'],
  kfPickAll: ['Alle Fragen der Liste auswählen', 'Select every question in the list'],
  kfSource: ['Gefunden über', 'Found through'],

  // Where the questions come from
  kfRunsGoogle: ['Google-Fragen werden geladen', 'Loading Google questions'],
  kfEndGoogle: [
    '{count, plural, one {Eine neue Frage geladen} other {# neue Fragen geladen}}',
    '{count, plural, one {One new question loaded} other {# new questions loaded}}',
  ],
  kfEndNoGoogle: ['Keine neuen Fragen gefunden', 'No new questions found'],
  kfReasonNoGoogle: [
    'Google kennt dazu keine weiteren Fragen, oder sie stehen schon in der Liste.',
    'Google knows no further questions about this, or they are in the list already.',
  ],
  kfHere: [
    '{count, plural, =0 {Nichts gefunden} other {# gefunden}}',
    '{count, plural, =0 {Nothing found} other {# found}}',
  ],
  kfChecked: ['{count} geprüft', '{count} checked'],
  kfFetching: ['Wird geholt', 'On its way'],
  kfFreeText: [
    'Vorschläge von Google und was du schon hast.',
    'Suggestions from Google and what you already have.',
  ],
  kfGoogleText: [
    'Was Menschen bei Google fragen, mit Suchen im Monat.',
    'What people ask Google, with searches per month.',
  ],
  kfGoogleNone: ['Dazu gibt es bei Google keine Fragen.', 'Google has no questions about this.'],
  kfNumbers: ['Suchzahlen', 'Search numbers'],
  kfNumbersText: [
    '{count, plural, =0 {Suchen im Monat und Verlauf.} one {Suchen im Monat für eine Frage.} other {Suchen im Monat für # Fragen.}}',
    '{count, plural, =0 {Searches per month and course.} one {Searches per month for one question.} other {Searches per month for # questions.}}',
  ],
  kfNumbersAll: ['Alle Fragen sind geprüft.', 'Every question is checked.'],
  kfModelsText: [
    '{count, plural, =0 {Wonach KI-Assistenten zu deinem Thema suchen.} one {Wonach KI-Assistenten bei einer Frage suchen.} other {Wonach KI-Assistenten bei # Fragen suchen.}}',
    '{count, plural, =0 {What AI assistants search for on your topic.} one {What AI assistants search for with one question.} other {What AI assistants search for with # questions.}}',
  ],
  kfModelsHere: [
    'Wonach KI-Assistenten suchen, steht in der Recherche.',
    'What AI assistants search for stands in the research.',
  ],
  kfSetup: [
    'Für Google-Fragen, Suchzahlen und KI-Antworten fehlen Marktdaten',
    'Google questions, search numbers and AI answers need market data',
  ],
  kfAnswers: ['KI-Antworten', 'AI answers'],
  kfAnswersBuy: ['Fragen aus KI-Antworten holen', 'Get questions from AI answers'],
  kfAnswersText: [
    'Fragen, die {engines} schon beantwortet haben.',
    'Questions {engines} have answered already.',
  ],
  kfAnswersNone: [
    'Dazu gibt es noch keine beantworteten Fragen.',
    'There are no answered questions about this yet.',
  ],
  kfAnswersOmitted: [
    '{count, plural, one {Eine Frage passte nicht mehr in die Liste.} other {# Fragen passten nicht mehr in die Liste.}}',
    '{count, plural, one {One question no longer fit in the list.} other {# questions no longer fit in the list.}}',
  ],
  kfAnswersSkipped: [
    '{count, plural, one {Eine Frage war nicht lesbar und fehlt.} other {# Fragen waren nicht lesbar und fehlen.}}',
    '{count, plural, one {One question was unreadable and is missing.} other {# questions were unreadable and are missing.}}',
  ],
  kfOff: ['Nicht verfügbar', 'Not available'],
  kfAnswersRight: [
    'Kaufen darf das nur, wer KI-Prüfungen starten darf. Frag deinen Admin.',
    'Only people who may start AI checks can buy this. Ask your admin.',
  ],
  kfAnswersOff: ['Dafür fehlt der Zugang zu KI-Daten.', 'This needs access to AI data.'],
  kfAnswersOffAsk: [
    'Dafür fehlt der Zugang zu KI-Daten. Frag den Betreiber.',
    'This needs access to AI data. Ask the operator.',
  ],
  kfAnswersSetUp: ['Einrichten', 'Set up'],
  kfAnswersClosed: ['Käufe sind gerade pausiert.', 'Purchases are paused right now.'],
  kfAnswersAway: ['KI-Daten sind gerade nicht erreichbar.', 'AI data cannot be reached right now.'],
  kfAnswersMarket: [
    'Für {place} gibt es diese Fragen nicht. Suche oben mit einer anderen Region.',
    'These questions do not exist for {place}. Search with another region above.',
  ],
  kfAiRequests: ['KI-Anfragen', 'AI requests'],
  kfAiNote: [
    'Geschätzte Anfragen bei ChatGPT im Monat, Stand {month}. Suchen bei Google zählen nicht dazu.',
    'Estimated requests to ChatGPT per month, as of {month}. Searches on Google are not included.',
  ],
  kfAiNoNumber: ['Für diese Frage gibt es keine Schätzung.', 'There is no estimate for this question.'],
  kfAiUnknown: ['Dazu liegen noch keine KI-Antworten vor.', 'There are no AI answers for this yet.'],
  kfCited: ['{engine} zitiert dich auf Platz {place}', '{engine} cites you in place {place}'],

  // The list and its groups
  kfDemand: ['Mit Nachfrage', 'With demand'],
  kfDemandNote: [
    'Danach suchen Menschen bei Google oder fragen KI-Assistenten.',
    'People search for these on Google or ask AI assistants.',
  ],
  kfUnknownNote: [
    'Wie oft danach gesucht wird, ist noch offen.',
    'How often people search for these is not known yet.',
  ],
  kfLowNote: [
    'Geprüft und ohne messbare Suchen. Eine Antwort lohnt sich selten.',
    'Checked and without measurable searches. An answer rarely pays off.',
  ],
  kfUnrelatedNote: [
    'Diese Fragen haben mit deinem Thema wenig zu tun.',
    'These questions have little to do with your topic.',
  ],
  kfSimilar: ['+{count} ähnliche', '+{count} similar'],
  kfSimilarNote: [
    'Fast gleiche Fragen. Jede hat ihre eigene Zahl, sie werden nicht addiert.',
    'Almost the same questions. Each has its own number, they are never added up.',
  ],
  kfShowMore: ['Weitere {count} zeigen', 'Show {count} more'],
  kfIsWatched: ['Beobachtest du in der KI-Sichtbarkeit', 'You watch this in AI visibility'],
  kfIsSaved: ['Steht in deiner Keyword-Datenbank', 'Is in your keyword database'],

  // A source that brought nothing
  kfNothing: ['Zu „{topic}“ gibt es keine kostenlosen Fragen', 'No free questions about “{topic}”'],
  kfNothingBought: ['Zu „{topic}“ fragt kaum jemand', 'Hardly anyone asks about “{topic}”'],
  kfFailed: ['Die Suche nach Fragen hat nicht geklappt', 'The search for questions did not work'],
  kfFailedHint: [
    'Nicht jede Quelle hat geantwortet. Versuch es noch einmal.',
    'Not every source answered. Try again.',
  ],
  kfBroaderHint: ['Versuch es mit einem allgemeineren Begriff.', 'Try a broader term.'],
  kfOtherHint: [
    'Versuch es mit einem anderen Wort für dasselbe Thema.',
    'Try another word for the same topic.',
  ],
  kfAgain: ['Noch einmal suchen', 'Search again'],
  kfSearched: ['Durchsucht: {where}', 'Searched: {where}'],

  // One question
  kfWorth: ['Lohnt sich diese Frage?', 'Is this question worth it?'],
  kfDemandVerdict: ['Danach wird gesucht.', 'People search for this.'],
  kfAskedVerdict: ['Danach wird ChatGPT gefragt.', 'People ask ChatGPT this.'],
  kfCitedVerdict: [
    'KI-Assistenten zitieren dich dazu schon.',
    'AI assistants cite you for this already.',
  ],
  kfCitedStep: ['Halte deine Antwort aktuell.', 'Keep your answer up to date.'],
  kfDemandStep: ['Plane dazu einen Inhalt.', 'Plan content about it.'],
  kfRanked: [
    'Du stehst damit bei Google auf Platz {position}. Baue die Seite aus.',
    'You rank at position {position} on Google for it. Extend the page.',
  ],
  kfUnknownVerdict: [
    'Wie oft danach gesucht wird, ist offen.',
    'How often people search for it is open.',
  ],
  kfUnknownStep: ['Hol zuerst die Suchzahlen.', 'Get the search numbers first.'],
  kfNoNumberStep: [
    'Dazu gibt es keine Zahl. Nimm eine ähnliche Frage mit Nachfrage.',
    'There is no number for it. Take a similar question with demand.',
  ],
  kfLowVerdict: ['Danach sucht kaum jemand.', 'Hardly anyone searches for this.'],
  kfLowStep: ['Nimm lieber eine Frage mit Nachfrage.', 'Better take a question with demand.'],
  kfUnrelatedVerdict: [
    'Das passt vermutlich nicht zu deinem Thema.',
    'This probably does not fit your topic.',
  ],
  kfUnrelatedStep: [
    'Nimm sie nur, wenn du sie beantworten willst.',
    'Only take it if you want to answer it.',
  ],
  kfGetNumbers: ['Suchzahlen holen', 'Get search numbers'],
  kfSearchesNote: [
    'So oft wird im Monat bei Google danach gesucht. Anfragen an KI-Assistenten zählen nicht dazu.',
    'How often people search for it on Google in a month. Requests to AI assistants are not included.',
  ],
  kfYear: ['Gesucht im Jahr', 'Searches over the year'],
  kfYearPeak: ['Am meisten im {month}: {value}', 'Most in {month}: {value}'],
  kfMonthMissing: ['Für diesen Monat liegt kein Wert vor.', 'There is no value for this month.'],
  kfSimilarTitle: ['Ähnliche Fragen', 'Similar questions'],
  kfToWatched: ['Zur beobachteten Frage', 'To the watched question'],
  kfKeyword: ['Keyword-Datenbank', 'Keyword database'],
  kfInLists: [
    '{count, plural, one {In der Liste {lists}} other {In den Listen {lists}}}',
    '{count, plural, one {In the list {lists}} other {In the lists {lists}}}',
  ],
  kfToKeyword: ['Zum Keyword', 'To the keyword'],

  // Actions
  kfWatch: ['Beobachten', 'Watch'],
  kfAllWatched: ['Beobachtest du schon', 'You watch these already'],
  kfWatchLanguage: [
    'Beobachten geht bisher auf Deutsch und Englisch',
    'Watching works in German and English so far',
  ],
  kfPlanOne: ['Wähle genau eine Frage', 'Select exactly one question'],
  kfCopied: [
    '{count, plural, one {Eine Frage kopiert.} other {# Fragen kopiert.}}',
    '{count, plural, one {One question copied.} other {# questions copied.}}',
  ],
  kfWatched: [
    '{count, plural, =0 {Keine Frage wird neu beobachtet.} one {Eine Frage wird jetzt beobachtet.} other {# Fragen werden jetzt beobachtet.}}',
    '{count, plural, =0 {No further question is watched.} one {One question is watched now.} other {# questions are watched now.}}',
  ],
  kfSaveLine: [
    '{count, plural, one {Eine Frage speichern} other {# Fragen speichern}}',
    '{count, plural, one {Save one question} other {Save # questions}}',
  ],
  kfSaveCount: [
    '{count, plural, one {Frage speichern} other {# speichern}}',
    '{count, plural, one {Save question} other {Save #}}',
  ],
  kfSaveHint: [
    'Sie stehen danach in deiner Keyword-Datenbank.',
    'They stand in your keyword database afterwards.',
  ],
  kfSaved: [
    '{added} gespeichert, {existing} waren schon da.',
    '{added} saved, {existing} were already there.',
  ],
  kfSavedNow: [
    '{count, plural, one {Eine Frage steht in deiner Keyword-Datenbank.} other {# Fragen stehen in deiner Keyword-Datenbank.}}',
    '{count, plural, one {One question is in your keyword database.} other {# questions are in your keyword database.}}',
  ],

  // Why something stayed as it was
  kfAndMore: ['und {count} weitere', 'and {count} more'],
  kfStayDuplicate: ['Gibt es schon in anderer Schreibweise', 'Exists already in another spelling'],
  kfStayLimit: [
    'Kein Platz mehr, {limit} Fragen sind das Höchste',
    'No room left, {limit} questions are the most',
  ],
  kfStayRunning: ['Wird gerade gemessen', 'Is being measured right now'],
  kfStayMissing: ['Gibt es nicht mehr', 'No longer exists'],
  kfStayPaused: ['Ist pausiert', 'Is paused'],
  kfStayLong: ['Länger als 180 Zeichen', 'Longer than 180 characters'],
  kfStayWords: ['Lässt sich nicht als Keyword speichern', 'Cannot be saved as a keyword'],
  kfStayLists: ['Eine Obergrenze ist erreicht', 'A limit is reached'],
  kfStayConflict: ['Wurde gerade geändert, versuch es noch einmal', 'Was changed just now, try again'],
  kfStayNoQuestion: ['Ist keine Frage', 'Is not a question'],

  // Watching questions of the keyword database
  kfWatchInAi: ['In KI-Sichtbarkeit beobachten', 'Watch in AI visibility'],
  kfWatchShort: ['KI beobachten', 'Watch in AI'],
  kfWatchNoQuestion: ['Wähle Keywords, die Fragen sind', 'Select keywords that are questions'],
  kfWatchMost: ['Höchstens {count} auf einmal', 'At most {count} at once'],
  kfRoom: ['{count} von {limit} Plätzen sind belegt.', '{count} of {limit} places are taken.'],
  kfPlan: ['Zeitplan', 'Schedule'],
  kfPlanNow: [
    '„{name}“ misst jetzt {count, plural, one {eine Frage} other {# Fragen}}',
    '“{name}” now measures {count, plural, one {one question} other {# questions}}',
  ],
  kfPlanCosts: ['Höchstens {after} je Lauf.', 'At most {after} per run.'],
  kfPlanCostsMore: [
    'Höchstens {after} je Lauf statt bisher {before}.',
    'At most {after} per run instead of {before}.',
  ],
  kfPlanLimit: ['Dein Limit bleibt bei {price}.', 'Your limit stays at {price}.'],
  kfPlanPayer: ['Zahler: {payer}.', 'Payer: {payer}.'],
  kfPlanFull: [
    '„{name}“ hat {count, plural, =0 {keinen Platz mehr} one {noch Platz für eine Frage} other {noch Platz für # Fragen}}',
    '“{name}” {count, plural, =0 {has no room left} one {has room for one more question} other {has room for # more questions}}',
  ],
  kfPlanFullHint: [
    'Dein Limit je Lauf deckt nicht mehr. Wähle weniger Fragen oder erhöhe es im Zeitplan.',
    'Your limit per run covers no more. Select fewer questions or raise it in the schedule.',
  ],
  kfToPlan: ['Zum Zeitplan', 'To the schedule'],
  kfBrandTitle: ['Wie heißt deine Marke?', 'What is your brand called?'],
  kfBrand: ['Marke', 'Brand'],
  kfBrandHint: [
    'Danach suchen wir in den Antworten der KI-Assistenten.',
    'We look for it in the answers of the AI assistants.',
  ],
} satisfies Record<string, readonly [string, string]>
