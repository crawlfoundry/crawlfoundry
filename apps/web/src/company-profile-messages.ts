// What the agents know about the company: the strategist's proposal, the
// person's answer and what happens next.
export const companyProfileMessages = {
  fpTitle: ['Firmenprofil', 'Company profile'],
  fpReview: ['Firmenprofil prüfen', 'Review company profile'],
  fpView: ['Vorschlag ansehen', 'View proposal'],

  // Above the plan
  fpWaits: ['Dein Stratege wartet auf dich', 'Your strategist is waiting for you'],
  fpWaitsHint: [
    'Er hat ein Firmenprofil vorgeschlagen. Neue Aufgaben plant er erst, wenn du es bestätigt hast.',
    'It has proposed a company profile. It plans new tasks once you have confirmed it.',
  ],
  fpWaitsOther: [
    'Das Firmenprofil wartet auf Bestätigung',
    'The company profile is waiting for approval',
  ],
  fpWaitsOtherHint: [
    'Neue Aufgaben plant der Stratege erst danach. Bestätigen kann, wer diese Website verwaltet.',
    'The strategist plans new tasks after that. Someone who manages this website can confirm it.',
  ],
  fpChange: [
    'Dein Stratege möchte das Firmenprofil ändern',
    'Your strategist wants to change the company profile',
  ],
  fpChangeHint: [
    'Bis zur Entscheidung gilt das bisherige Profil. Die Arbeit geht damit weiter.',
    'The current profile stays valid until then. Work continues with it.',
  ],
  // Without the area Agents, when an agent connected from outside sent the proposal.
  fpSent: ['Vorschlag für das Firmenprofil', 'Proposal for the company profile'],
  fpSentHint: [
    'Ein verbundener Agent hat ihn geschickt. Er gilt erst, wenn du ihn bestätigst.',
    'A connected agent sent it. It applies once you confirm it.',
  ],
  fpSentOtherHint: [
    'Ein verbundener Agent hat ihn geschickt. Bestätigen kann ihn, wer diese Website verwaltet.',
    'A connected agent sent it. Someone who manages this website can confirm it.',
  ],
  fpReads: ['Dein Stratege liest gerade deine Website', 'Your strategist is reading your website'],
  fpReadsHint: [
    'Danach schlägt er dir ein Firmenprofil vor.',
    'It will then propose a company profile to you.',
  ],
  fpStart: [
    'Dein Stratege kennt deine Firma noch nicht',
    'Your strategist does not know your company yet',
  ],
  fpStartHint: [
    'Er liest zuerst deine Website und schlägt ein Firmenprofil vor. Erst wenn du es bestätigst, plant er neue Aufgaben.',
    'It first reads your website and proposes a company profile. Once you confirm it, it plans new tasks.',
  ],
  fpRefused: ['Es gibt noch kein bestätigtes Firmenprofil', 'There is no confirmed company profile yet'],
  fpRefusedHint: [
    'Der letzte Vorschlag wurde abgelehnt. Neue Aufgaben plant dein Stratege erst mit einem bestätigten Profil. Starte dafür die Analyse neu.',
    'The last proposal was rejected. Your strategist plans new tasks only with a confirmed profile. Start the analysis again for that.',
  ],
  fpAnalyse: ['Website analysieren', 'Analyze website'],
  fpAgain: ['Neu analysieren', 'Analyze again'],

  // Review
  fpAsk: [
    'So verstehen deine Agenten deine Firma. Stimmt das?',
    'This is how your agents understand your company. Is it right?',
  ],
  fpAskChange: [
    'Ein Agent hat etwas Neues gefunden. Soll das Profil so angepasst werden?',
    'An agent found something new. Should the profile be changed like this?',
  ],
  fpBrand: ['Marke', 'Brand'],
  fpOffer: ['Angebot', 'Offering'],
  fpAudience: ['Zielgruppe', 'Audience'],
  fpTone: ['Ansprache', 'Tone of voice'],
  fpGoals: ['Ziele', 'Goals'],
  fpToneHint: ['Zum Beispiel: Du, freundlich und sachlich', 'For example: friendly and factual'],
  fpGoalsHint: ['Was soll deine Website zuerst erreichen?', 'What should your website achieve first?'],
  fpOptional: ['{field} (optional)', '{field} (optional)'],
  fpBefore: ['Bisher: {text}', 'Until now: {text}'],
  fpMore: ['Angaben ändern und Fundstellen ansehen', 'Change details and view sources'],
  fpRest: ['Übrige Angaben ansehen', 'View the other details'],
  fpSources: [
    '{count, plural, one {# Fundstelle} other {# Fundstellen}}',
    '{count, plural, one {# source} other {# sources}}',
  ],
  fpOwn: ['Von dir angegeben', 'Provided by you'],
  fpOpen: ['Noch offen', 'Still open'],
  fpChanged: [
    'Das Profil oder die Notizen wurden geändert, nachdem der Agent sie gelesen hat. Prüfe die Angaben besonders genau.',
    'The profile or its notes changed after the agent read them. Please check the details carefully.',
  ],
  fpNoRight: [
    'Bestätigen kann, wer diese Website verwaltet.',
    'Someone who manages this website can confirm it.',
  ],
  fpConfirm: ['Bestätigen', 'Confirm'],
  fpReject: ['Ablehnen', 'Reject'],
  fpConflict: [
    'Inzwischen gibt es einen neueren Stand. Es wurde nichts gespeichert.',
    'There is a newer version now. Nothing was saved.',
  ],
  fpReload: ['Neuen Stand laden', 'Load the new version'],

  // Reject
  fpRejectTitle: ['Vorschlag ablehnen', 'Reject proposal'],
  fpReason: ['Was stimmt nicht? (optional)', 'What is wrong? (optional)'],
  fpReasonHint: [
    'Zum Beispiel: Den Verleih gibt es nicht mehr.',
    'For example: We no longer offer rentals.',
  ],
  fpRejectText: [
    'Dein Stratege liest das bei der nächsten Analyse. Bis du einen Vorschlag bestätigst, plant er keine neuen Aufgaben.',
    'Your strategist reads this in the next analysis. Until you confirm a proposal, it plans no new tasks.',
  ],
  fpRejectKeep: [
    'Das bestätigte Profil bleibt gültig. Dein Grund fließt in den nächsten Vorschlag ein.',
    'The confirmed profile stays valid. Your reason informs the next proposal.',
  ],

  // What happens next
  fpDone: ['Das Firmenprofil ist bestätigt', 'The company profile is confirmed'],
  fpDoneText: [
    'Ab jetzt arbeiten alle Agenten damit. Neue Aufgaben plant dein Stratege beim nächsten geplanten Lauf. Ändern kannst du das Profil jederzeit unter „Wissen“.',
    'All agents work with it from now on. Your strategist plans new tasks on its next scheduled run. You can change the profile any time under “Knowledge”.',
  ],
  fpDoneAlone: [
    'Ab jetzt arbeiten alle Agenten damit. Ändern kannst du das Profil jederzeit unter „Wissen“.',
    'All agents work with it from now on. You can change the profile any time under “Knowledge”.',
  ],
  fpRejected: ['Der Vorschlag ist abgelehnt', 'The proposal is rejected'],
  fpRejectedText: [
    'Für einen neuen Vorschlag starte die Analyse noch einmal. Dein Stratege berücksichtigt dabei deinen Grund. Vor dem Start siehst du die Kosten.',
    'Start the analysis again for a new proposal. Your strategist takes your reason into account. You see the cost before it starts.',
  ],
  fpRejectedKeep: [
    'Das bisherige Firmenprofil bleibt gültig. Deine Agenten arbeiten damit weiter.',
    'The current company profile stays valid. Your agents keep working with it.',
  ],
  fpFinish: ['Fertig', 'Done'],
} as const
