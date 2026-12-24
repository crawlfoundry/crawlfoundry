export const overviewAiMessages = {
  ovaTitle: ['Wie sichtbar bist du in KI?', 'How visible are you in AI?'],
  ovaTitleNote: [
    'Eine Besucherquelle zeigt Besuche, eigene Fragen zeigen Nennungen.',
    'A visitor source shows visits, your own questions show mentions.',
  ],
  ovaVisits: ['Kommen Besucher über KI?', 'Do visitors come from AI?'],
  ovaVisitsNote: [
    'Das zeigt dir deine Besucherquelle, kostenlos.',
    'Your visitor source shows you, free of charge.',
  ],
  ovaConnect: ['Besucherquelle verbinden', 'Connect a visitor source'],
  ovaAnswers: ['Nennen dich KI-Assistenten?', 'Do AI assistants mention you?'],
  ovaAnswersNote: ['Das misst du mit eigenen Fragen.', 'You measure this with your own questions.'],
  ovaAdd: ['Erste Frage anlegen', 'Add your first question'],
  ovaTracking: ['KI-Tracking', 'AI tracking'],
  ovaAtLeast: ['mind.', 'at least'],
  ovaUnitVisits: [
    '{count, plural, one {Besuch} other {Besuche}}',
    '{count, plural, one {visit} other {visits}}',
  ],
  ovaUnitArrivals: [
    '{count, plural, one {Aufruf} other {Aufrufe}}',
    '{count, plural, one {view} other {views}}',
  ],
  ovaBefore: ['zum Zeitraum davor', 'on the period before'],
  ovaShareVisits: ['aller Besuche', 'of all visits'],
  ovaShareArrivals: ['aller Aufrufe', 'of all views'],
  ovaFloor: [
    'Gemessen, aber eine Untergrenze: Viele KI-Apps nennen keine Herkunft. Google AI Overviews sind nicht erkennbar.',
    'Measured, but a lower bound: many AI apps send no referrer. Google AI Overviews cannot be told apart.',
  ],
  ovaByDay: ['Aus KI-Diensten je Tag', 'From AI services by day'],
  ovaByWeek: ['Aus KI-Diensten je Woche', 'From AI services by week'],
  ovaServices: ['Über welchen Dienst?', 'Through which service?'],
  ovaPages: ['Auf welche Seiten?', 'To which pages?'],
  ovaService: ['Dienst', 'Service'],
  ovaPage: ['Seite', 'Page'],
  ovaChange: ['Änderung', 'Change'],
  ovaNoVisits: [
    'In diesem Zeitraum kam kein erkennbarer Besuch aus einem KI-Dienst.',
    'No recognizable visit from an AI service in this period.',
  ],
  ovaNoVisitsNote: [
    'Deine Besucherquelle ist verbunden und wird weiter geprüft.',
    'Your visitor source is connected and is checked further.',
  ],
  ovaLater: [
    'Besuche aus KI kommen mit dem nächsten täglichen Abruf dazu.',
    'Visits from AI are added with the next daily fetch.',
  ],
  ovaFailed: [
    'Die Besuche aus KI ließen sich nicht abrufen. Der nächste tägliche Abruf versucht es erneut.',
    'Visits from AI could not be fetched. The next daily fetch tries again.',
  ],
  ovaOtherSpan: [
    'Für diesen Zeitraum sind keine Besuche aus KI gespeichert. Er wird geladen, wenn jemand mit Verwaltungsrecht ihn öffnet. Die letzten 30 Tage kommen mit dem täglichen Abruf.',
    'No visits from AI are stored for this period. It loads when someone who manages this website opens it. The last 30 days arrive with the daily fetch.',
  ],
  ovaDisturbed: [
    'Deine Besucherquelle liefert gerade keine Werte.',
    'Your visitor source delivers no figures right now.',
  ],
  ovaToSource: ['Zur Besucherquelle', 'Go to the visitor source'],
  ovaHelpVisits: ['So werden Besuche aus KI gezählt', 'How visits from AI are counted'],
  ovaHelpVisits1: [
    'Ein Besuch zählt, wenn deine Besucherquelle einen KI-Dienst als Herkunft meldet, etwa chatgpt.com oder perplexity.ai.',
    'A visit counts when your visitor source reports an AI service as its origin, such as chatgpt.com or perplexity.ai.',
  ],
  ovaHelpVisits2: [
    'Die Zahl ist eine Untergrenze. Apps und kopierte Links geben oft keine Herkunft weiter.',
    'The number is a lower bound. Apps and copied links often pass on no origin.',
  ],
  ovaHelpVisits3: [
    'Klicks aus Google AI Overviews kommen als normale Google-Suche an und lassen sich nicht trennen.',
    'Clicks from Google AI Overviews arrive as ordinary Google searches and cannot be separated.',
  ],
  ovaHelpArrivals: [
    'Deine Besucherquelle merkt sich die Herkunft je Seitenaufruf. Deshalb zählen hier Aufrufe statt Besuche.',
    'Your visitor source keeps the origin per page view. That is why views are counted here instead of visits.',
  ],
  ovaMentioned: [
    '{total, plural, one {von # Antwort nennt dich} other {von # Antworten nennen dich}}',
    '{total, plural, one {of # answer mentions you} other {of # answers mention you}}',
  ],
  ovaCited: [
    '{count, plural, one {verlinkt deine Website} other {verlinken deine Website}}',
    '{count, plural, one {links to your website} other {link to your website}}',
  ],
  ovaSincePairs: [
    'Verglichen mit derselben Frage beim selben Assistenten, {pairs} Paare',
    'Compared with the same question at the same assistant, {pairs} pairs',
  ],
  ovaSample: [
    '{questions, plural, one {Eine Frage} other {# Fragen}}, {assistants, plural, one {ein Assistent} other {# Assistenten}}. Echte Nutzer fragen anders.',
    '{questions, plural, one {One question} other {# questions}}, {assistants, plural, one {one assistant} other {# assistants}}. Real users ask differently.',
  ],
  ovaRunning: [
    'Eine Messung läuft und zählt, sobald sie fertig ist.',
    'A measurement is running and counts once it is finished.',
  ],
  ovaPointsShort: [' Pkt.', ' pts'],
  ovaLineShare: [
    'Anteil der Antworten, die dich nennen oder verlinken, je Messung',
    'Share of answers that mention or link to you, by measurement',
  ],
  ovaNamed: ['Genannt', 'Mentioned'],
  ovaLinked: ['Verlinkt', 'Linked'],
  ovaOneRun: [
    'In diesem Zeitraum liegt erst eine Messung. Ein Verlauf braucht zwei.',
    'This period holds one measurement. A trend needs two.',
  ],
  ovaNoCourse: [
    'In diesem Zeitraum gab es keine volle Messung. Einzelne und nachgeholte Antworten zählen nur in den Zahlen.',
    'This period holds no complete measurement. Single and repeated answers only count in the figures.',
  ],
  ovaNoRun: ['In diesem Zeitraum liegt keine Messung.', 'There is no measurement in this period.'],
  ovaToTracking: ['Zum KI-Tracking', 'Go to AI tracking'],
  ovaWho: ['Wer nennt dich?', 'Who mentions you?'],
  ovaOthers: ['Wen nennen sie noch?', 'Whom else do they mention?'],
  ovaSources: ['Worauf verlinken sie?', 'What do they link to?'],
  ovaAssistant: ['Assistent', 'Assistant'],
  ovaBrand: ['Marke', 'Brand'],
  ovaDomain: ['Domain', 'Domain'],
  ovaYou: ['du', 'you'],
  ovaNameHint: ['Ergänzen', 'Add name'],
  ovaNameTitle: ['Markenname ergänzen', 'Add the brand name'],
  ovaShare: ['Anteil', 'Share'],
  ovaNobody: ['Noch keine Nennung.', 'No mention yet.'],
  ovaAllSources: ['Alle Seiten in KI-Zitate', 'All pages in AI citations'],
  ovaNoModule: [
    'Das Modul „Wettbewerb“ ist ausgeschaltet.',
    'The “Competition” module is switched off.',
  ],
  ovaNoModuleNote: [
    'Mit ihm siehst du deinen Anteil an allen Nennungen.',
    'With it you see your share of all mentions.',
  ],
  ovaNoRival: ['Noch kein Wettbewerber eingetragen.', 'No competitor added yet.'],
  ovaNoRivalNote: [
    'Danach siehst du deinen Anteil an allen Nennungen.',
    'Then you see your share of all mentions.',
  ],
  ovaHelpShare: ['So entsteht der Anteil', 'How the share is made'],
  ovaHelpShare1: [
    'Antworten, die deine Marke nennen, geteilt durch alle Nennungen von dir und deinen eingetragenen Wettbewerbern. Je Antwort zählt eine Marke einmal.',
    'Answers that mention your brand, divided by all mentions of you and your added competitors. A brand counts once per answer.',
  ],
  ovaHelpShare2: [
    '{count, plural, =0 {Fragen, die deine Marke schon enthalten, zählen nicht mit. Zurzeit gibt es keine.} one {Eine Frage enthält deine Marke schon und zählt deshalb nicht mit.} other {# Fragen enthalten deine Marke schon und zählen deshalb nicht mit.}}',
    '{count, plural, =0 {Questions that already contain your brand are left out. There are none at present.} one {One question already contains your brand and is left out.} other {# questions already contain your brand and are left out.}}',
  ],
  ovaNoSources: ['Keine Antwort enthielt einen Link.', 'No answer contained a link.'],
  ovaHelpAnswers: ['So entsteht die Stichprobe', 'How the sample is made'],
  ovaHelpAnswers1: [
    'Crawl Foundry stellt deine beobachteten Fragen den gewählten Assistenten. Gezählt werden alle Antworten im Zeitraum, je Herkunft getrennt.',
    'Crawl Foundry asks the chosen assistants your tracked questions. All answers of the period count, separately for each origin.',
  ],
  ovaHelpAnswers2: [
    '„Genannt“ heißt: Deine Marke steht im Text. „Verlinkt“ heißt: Die Antwort führt zu {domain}.',
    '“Mentioned” means your brand is in the text. “Linked” means the answer leads to {domain}.',
  ],
  ovaHelpAnswers3: [
    'Es ist eine Stichprobe. Sie zeigt nicht, wie oft echte Nutzer dich sehen, und dieselbe Frage kann morgen anders beantwortet werden.',
    'It is a sample. It does not show how often real users see you, and the same question may be answered differently tomorrow.',
  ],
} satisfies Record<string, readonly [string, string]>
