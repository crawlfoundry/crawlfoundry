// The Prompt Explorer asking the models a website has connected itself.
export const ownModelMessages = {
  omWho: ['Wer antwortet?', 'Who answers?'],
  omAssistants: ['Assistenten', 'Assistants'],
  omOwn: ['Deine Modelle', 'Your models'],
  omFree: ['Kostenlos', 'Free'],
  omFreePrice: ['kostenlos', 'free'],
  omPickModel: ['Modell wählen', 'choose a model'],
  omPickSite: ['Website wählen', 'choose a website'],
  omFromTeam: ['Guthaben deiner Organisation', 'Balance of your organization'],
  omFromNobody: ['Kostet nichts', 'Costs nothing'],
  omViaTeam: ['Guthaben', 'Balance'],
  omViaConnect: ['Connect', 'Connect'],
  omViaKey: ['Eigener Zugang', 'Own access'],
  omViaServer: ['Eigener Server', 'Own server'],
  omSearches: ['sucht im Web', 'searches the web'],

  omForSite: ['Für welche Website fragst du?', 'Which website is the question for?'],
  omForSiteText: [
    'Deine Modelle gehören zu einer Website. Dort bleiben auch die Antworten.',
    'Your models belong to a website. The answers stay there as well.',
  ],
  omNoSite: ['Lege zuerst eine Website an', 'Add a website first'],

  omNone: ['Noch kein eigenes Modell verbunden', 'No model of your own connected yet'],
  omNoneText: ['Wähle einen Weg.', 'Choose a way.'],
  omNoneOthers: [
    'Verbinden kann es die Person, die diese Installation betreibt.',
    'The person who runs this installation can connect one.',
  ],
  omWayConnect: [
    'Modelle über dein Guthaben bei Crawl Foundry',
    'Models through your balance at Crawl Foundry',
  ],
  omWayKey: [
    'Schlüssel eines Anbieters, Rechnung direkt an dich',
    'Key of a provider, billed directly to you',
  ],
  omWayServer: [
    'Lokales Modell, kostet nichts. Anleitung öffnen',
    'Local model, costs nothing. Open the guide',
  ],

  omConfirm: ['Für höchstens {price} fragen', 'Ask for at most {price}'],
  omLimitLeft: ['Noch frei im Ausgabenlimit', 'Left in the spending limit'],
  omBilledDirect: ['Die Rechnung kommt direkt vom Anbieter.', 'The provider bills you directly.'],
  omAnswering: [
    '{count, plural, one {# Modell antwortet} other {# Modelle antworten}}',
    '{count, plural, one {# model is answering} other {# models are answering}}',
  ],
  omSoon: ['Das dauert meist unter einer Minute.', 'This usually takes less than a minute.'],
  omSilent: ['{model} antwortet nicht', '{model} does not answer'],
  omSilentMany: [
    '{count, plural, other {# Modelle antworten nicht}}',
    '{count, plural, other {# models do not answer}}',
  ],
  omServerDown: ['Läuft der Server mit deinem Modell?', 'Is the server with your model running?'],
  omOthersHere: [
    '{count, plural, one {Die andere Antwort ist da.} other {Die anderen Antworten sind da.}}',
    '{count, plural, one {The other answer is here.} other {The other answers are here.}}',
  ],
  omAgain: ['Nochmal fragen', 'Ask again'],
} as const satisfies Record<string, readonly [string, string]>
