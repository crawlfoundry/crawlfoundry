import { auditRemedyMessages } from './audit-remedy-messages.ts'

export const auditProofMessages = {
  auOtherContent: ['Weitere Seiten mit gleichem Haupttext', 'Other pages with identical main text'],
  auProofContent: ['Haupttext', 'Main text'],
  auProofMatching: ['Gleiche Inhalte auf anderen Seiten', 'Matching content on other pages'],
  auProofLanguage: ['Zu prüfende Sprachverweise', 'Language links to review'],
  auProofAsset: ['Lokale Dateien im HTML', 'Local files declared in HTML'],
  auProofLimit: [
    'Bis zu vier lokale Beispiele mit Pfaden bis 160 Zeichen.',
    'Up to four local examples with paths of at most 160 characters.',
  ],
  auProofText: [
    'Ab {count, number} Wörtern vergleichen wir den bereinigten Haupttext einschließlich Satzzeichen. Abstände und Zeilenumbrüche werden vereinheitlicht.',
    'For pages with at least {count, number} words we compare extracted main text, including punctuation. Spaces and line breaks are normalized.',
  ],
  auProofInvalid: [
    'Fehler, Weiterleitung oder noindex am Ziel',
    'Error, redirect or noindex at destination',
  ],
  auProofOpen: ['Zielprüfung offen', 'Destination check pending'],
  auProofMissing: ['Rückverweis fehlt', 'Return link missing'],
  auProofUnknown: ['Ziel oder Rückverweis ungeprüft', 'Destination or return link not checked'],
  auProofAlt_missing: ['Alt-Attribut fehlt', 'Missing alt attribute'],
  auProofAlt_empty: ['Alt-Attribut leer', 'Empty alt attribute'],
  auProofAlt_present: ['Alt-Text vorhanden', 'Alt text present'],
  auProofStandard: ['Kein loading="lazy"', 'No loading="lazy"'],
  auProofStyle: ['Stylesheet', 'Stylesheet'],
  auProofScript: ['Skript', 'Script'],
  auProofSource: [
    'Die Angaben stammen aus dem HTML. Die Dateien wurden dafür nicht abgerufen. Ein Strich steht für eine fehlende oder nicht auswertbare Größenangabe.',
    'These details come from the HTML. No files were fetched for this check. A dash indicates a missing or unusable dimension.',
  ],
  auProofSourceMeasured: [
    'Bildmaße, Alt-Text und Ladeart stammen aus dem HTML. Der Statuscode stammt aus der HTTP-Antwort. Ein Strich steht für eine fehlende oder nicht auswertbare Größenangabe.',
    'Image dimensions, alt text and loading behavior come from the HTML. The status code comes from the HTTP response. A dash indicates a missing or unusable dimension.',
  ],
  auProofStatusCount: [
    'Status gemessen bei {measured, number} von {total, plural, one {# Beispiel} other {# Beispielen}} · {errors, plural, one {# Fehlerantwort} other {# Fehlerantworten}} (4xx/5xx)',
    'Status measured for {measured, number} of {total, plural, one {# example} other {# examples}} · {errors, plural, one {# error response} other {# error responses}} (4xx/5xx)',
  ],
  auProofStatusNone: [
    'Für die gezeigten Beispiele liegt keine verwertbare HTTP-Antwort vor.',
    'No usable HTTP response is available for the examples shown.',
  ],
  auProofPeer: ['Vergleichsseite', 'Compared page'],
  auProofReturnPeer: ['Sprachversion ohne Rückverweis', 'Language version without return link'],
  auProofAlternate: ['Sprachverweis', 'Language link'],
  auProofRedirectStart: ['Aufgerufene Adresse', 'Requested address'],
  auProofRedirects: ['Über Weiterleitungen erreicht', 'Reached through redirects'],
  auProofHops: [
    '{count, plural, one {# Weiterleitung} other {# Weiterleitungen}}',
    '{count, plural, one {# redirect} other {# redirects}}',
  ],
  auProofUnverified: [
    'Mindestens ein Sprachverweis zeigt auf eine andere Herkunft, liegt außerhalb der Auswahl oder wurde nicht abgerufen. Diese Ziele bleiben ungeprüft.',
    'At least one language link points to another origin, lies outside the selection or was not fetched. These targets remain unchecked.',
  ],
  auRefresh: ['Meta-Refresh', 'Meta refresh'],
  observedCanonicalTarget: [
    'Canonical-Ziel mit Fehler, Weiterleitung oder noindex',
    'Canonical target with error, redirect or noindex',
  ],
  observedInvalidAlternates: ['Ungültige Sprachziele', 'Invalid language targets'],
  observedMissingReturns: ['Sprachversionen ohne Rückverweis', 'Language versions without return link'],
  observedRedirectHops: ['Weiterleitungen in Folge', 'Consecutive redirects'],
  observedRefresh: ['Meta-Refresh im HTML', 'Meta refresh in HTML'],
  observedMainWords: ['Wörter im Hauptbereich', 'Words in the main area'],

  // Rule set 5: titles, reasons, observations and next steps.

  // Rule set 9: titles, reasons, observations and next steps.

  // Rule set 10: titles, reasons, observations and next steps.

  ...auditRemedyMessages,
} satisfies Record<string, readonly [string, string]>
