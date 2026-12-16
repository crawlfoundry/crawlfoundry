export const rankFeatureMessages = {
  rfTitle: ['SERP-Merkmale', 'SERP features'],
  rfOwn: ['Eigene Domain', 'Your domain'],
  rfOther: ['Nur andere Domains', 'Other domains only'],
  rfScope: [
    'Pro Keyword zählt die letzte gespeicherte Trefferliste im Zeitraum. Wähle eine Anzahl, um die Keywords zu sehen.',
    'Each keyword counts once, using its latest saved results in this period. Select a count to see the keywords.',
  ],
  rfHint: [
    'Eine eigene Quelle genügt für „Eigene Domain“. Ist das Merkmal sichtbar, aber die Quelle unklar, bleibt die Zuordnung offen. Ohne Beleg bleibt das Merkmal unbekannt.',
    'One source from your domain is enough to count as yours. If a feature is visible but the source is unclear, ownership stays open. Features without evidence remain unknown.',
  ],
  rfContext: ['Aktuelles Thema', 'Current topic'],
  rfMetrics: ['Kennzahlen vom {date}', 'Metrics recorded on {date}'],
} as const
