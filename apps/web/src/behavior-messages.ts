export const behaviorMessages = {
  bhPages: ['Interaktionen nach Seite', 'Interactions by page'],
  bhDevices: ['Alle Geräte zusammen', 'All devices combined'],
  bhRules: ['Wie entstehen die Hinweise?', 'How are suggestions chosen?'],
  bhExplanation: [
    'Die Hinweise sind Anhaltspunkte. Auch Klicks ohne erkennbares Ziel und schnelle Klickfolgen können beabsichtigt sein. Bei gleichem Klickhinweis stehen Seiten mit mehr solchen Ereignissen weiter oben.',
    'These suggestions are a starting point. Clicks without an obvious target and rapid sequences can be intentional. Pages with the same click suggestion are ordered by event count.',
  ],
  bhClicksRule: [
    'Ab {views, number} Aufrufen und {clicks, number} Klicks prüfen wir zuerst Klicks ohne erkennbares Ziel, dann schnelle Klickfolgen. Der Hinweis erscheint ab {events, number} Ereignissen des jeweiligen Typs und mindestens {clickShare, number} je 100 Klicks. Eine Folge beginnt beim dritten schnellen Klick im selben Feld. Beide Arten können sich überschneiden.',
    'With at least {views, number} views and {clicks, number} clicks, we look first for clicks without an obvious target, then for rapid sequences. A suggestion requires at least {events, number} events of one type and at least {clickShare, number} per 100 clicks. A sequence starts at the third rapid click in the same cell. The two types can overlap.',
  ],
  bhDepthRule: [
    'Ab {views, number} Aufrufen prüfen wir auch ohne Klicks, ob bei weniger als {reach, number} % der Aufrufe die Marke von 75 % der Seitenhöhe erreicht wurde. Ein Strich steht für fehlende oder nicht vergleichbare Werte.',
    'With at least {views, number} views, even without clicks, we check whether fewer than {reach, number}% of views reached 75% of the page height. A dash means the measurement is missing or cannot be compared.',
  ],
  bhLimited: [
    'Die Liste zeigt die 100 Seiten mit den meisten Aufrufen.',
    'The list shows the 100 most viewed pages.',
  ],
  bhBasis: [
    'Die Gesamtansicht enthält alle erfassten Ereignisse im Zeitraum. Die Liste zeigt nur Seiten mit Aufrufen in dieser Zeit. Ein Aufruf kann früher liegen oder fehlen.',
    'The site overview includes all events recorded in this period. The list only includes pages viewed during the period. A page view may be missing or may have happened earlier.',
  ],
  bhScrollCount: [
    '{count, plural, one {# Meldung} other {# Meldungen}}',
    '{count, plural, one {# event} other {# events}}',
  ],
  bhScrollGap: [
    'Wenn Aufrufe fehlen oder mehr Scrollmeldungen als Aufrufe vorliegen, lässt sich kein verlässlicher Anteil berechnen. Dort steht die Zahl der Meldungen.',
    'Where page views are missing or fewer than scroll events, a reliable percentage is unavailable. The number of scroll events is shown instead.',
  ],
  bhViews: ['Aufrufe', 'Views'],
  bhClicks: ['Klicks', 'Clicks'],
  bhReach: ['75 % erreicht', 'Reached 75%'],
  bhNoTarget: ['Ohne Ziel', 'No target'],
  bhSequences: ['Klickfolgen', 'Sequences'],
  bhSequenceLabel: ['Schnelle Klickfolgen', 'Rapid click sequences'],
  bhHint: ['Prüfhinweis', 'Suggestion'],
  bhDead: ['Klickziele prüfen', 'Check targets'],
  bhRage: ['Klickfolgen prüfen', 'Check sequences'],
  bhScroll: ['Lesetiefe prüfen', 'Check depth'],
  bhSmall: ['Wenig Daten', 'Limited data'],
  bhPartial: ['Lückenhafte Daten', 'Incomplete data'],
  bhNone: ['Kein Hinweis', 'No suggestion'],
  bhDeadAction: [
    'Prüfe, ob die häufig angeklickten Bereiche wie Links oder Schaltflächen aussehen.',
    'Check whether frequently clicked areas look like links or buttons.',
  ],
  bhRageAction: [
    'Prüfe, ob die Seite nach dem ersten Klick im markierten Bereich eine Rückmeldung gibt.',
    'Check whether the page responds to the first click in the highlighted area.',
  ],
  bhScrollAction: [
    'Prüfe, ob die wichtigste Information schon weiter oben auf der Seite erreichbar ist.',
    'Check whether readers can find the most important information higher up the page.',
  ],
  bhPartialAction: [
    'Einige Ereignisse passen nicht zur erfassten Gesamtzahl. Für diese Seite gibt es deshalb keine Empfehlung.',
    'Some event counts do not match the recorded totals. No suggestion is available for this page.',
  ],
  bhOpen: ['Klickkarte für {path} anzeigen', 'Show click map for {path}'],
  bhBack: ['Zur Seitenliste', 'Back to pages'],
  bhCount: [
    '{count, number} von {views, plural, one {# Aufruf} other {# Aufrufen}}',
    '{count, number} of {views, plural, one {# view} other {# views}}',
  ],
  bhMapFilter: ['Ereignisse auf der Klickkarte', 'Events on the click map'],
  bhCell: [
    'Zeile {row}, Spalte {column} · {count, plural, one {# Ereignis} other {# Ereignisse}}',
    'Row {row}, column {column} · {count, plural, one {# event} other {# events}}',
  ],
  bhMapNote: [
    'Die Zahl zeigt die Ereignisse je Feld. Kräftigere Farben bedeuten mehr Ereignisse in dieser Auswahl. Die Positionen sind relativ zur Seitenhöhe und Fensterbreite.',
    'Each cell shows its event count. Stronger colors mean more events within this selection. Positions are relative to page height and window width.',
  ],
  bhNoLayer: [
    'Für diese Auswahl liegen keine Ereignisse vor.',
    'No events recorded for this selection.',
  ],
  bhNoDepth: ['Noch keine Scrolltiefe gemessen.', 'No scroll depth recorded yet.'],
} as const
