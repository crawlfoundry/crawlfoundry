import { auditRemedyMessages } from './audit-remedy-messages.ts'

export const auditProofMessages = {
  auOutsideTitle: ['Titel außerhalb des Seitenkopfs', 'Titles outside the page head'],
  auOutsideDescription: ['Beschreibung außerhalb des Seitenkopfs', 'Descriptions outside the page head'],
  auNoWidth: ['Breite fehlt', 'Width missing'],
  auBadWidth: ['Breite ungültig', 'Invalid width'],
  auBadRefresh: ['Zeit oder Ziel ungültig', 'Invalid delay or destination'],
  auClickOnly: ['Klickbare Links ohne Adresse', 'Clickable links without an address'],
  auWithoutMain: [
    'Kein Hauptbereich angegeben. Wir vergleichen den sichtbaren Seitentext.',
    'No main area declared. We compare visible page text.',
  ],
  auOtherHostFiles: [
    'Dateien auf dieser Subdomain bleiben ungeprüft.',
    'Files on this additional host remain unchecked.',
  ],
  auWordsUncertain: ['Wortzahl unsicher', 'Word count uncertain'],
  auIncomingAtLeast: ['Mindestens {count, number}', 'At least {count, number}'],
  auFallbackImages: ['Davon Ersatzbilder', 'Of which fallback images'],
  auImageCandidate: ['Mögliche Bildquelle', 'Possible image source'],
  auFileVariant: ['Variante ungeprüft', 'Variant not checked'],
  auFilesIncomplete: ['Die Dateiliste ist unvollständig.', 'The file list is incomplete.'],
  auBrowserElements: ['Elemente vor und nach dem Laden', 'Elements before and after loading'],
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
  auFileType_image: ['Bild', 'Image'],
  auFileType_script: ['Skript', 'Script'],
  auFileType_style: ['Stilvorlage', 'Stylesheet'],
  auFileType_html: ['Webseite', 'Web page'],
  auFileType_text: ['Text', 'Text'],
  auFileType_json: ['Daten', 'Data'],
  auFileType_pdf: ['PDF', 'PDF'],
  auFileTypeUnknown: ['Dateityp –', 'File type –'],
  auFileCache: ['Speichern geregelt', 'Cache instructions present'],
  auProofSourceMeasured: [
    'Bildmaße, Alt-Text und Ladeart stammen aus dem HTML. Der Statuscode stammt aus der HTTP-Antwort. Die Zeit gilt bis zum Antwortbeginn. Ein Strich steht für fehlende oder unklare Angaben.',
    'Image dimensions, alt text and loading behavior come from the HTML. The status code comes from the HTTP response. Timing ends when the site starts responding. A dash indicates missing or ambiguous information.',
  ],
  auFileCoverage: [
    '{checked} Dateien geprüft, {unchecked} ungeprüft. {limit} wegen der Grenze, {robots} durch robots.txt gesperrt, {throttled} gebremst, {restricted} mit beschränktem Zugang, {unreachable} nicht erreichbar.',
    '{checked} files checked, {unchecked} unchecked. Of those, {limit} exceeded the limit, {robots} were blocked by robots.txt, {throttled} were rate limited, {restricted} had restricted access and {unreachable} were unreachable.',
  ],
  auFileLimit: [
    'Pro Lauf prüfen wir bis zu {limit} Dateien. Die Größe siehst du, wenn die Website sie angibt.',
    'We check up to {limit} files per run. Sizes appear when the website reports them.',
  ],
  auProofStatusCount: [
    'Status gemessen bei {measured, number} von {total, plural, one {# Beispiel} other {# Beispielen}} · {errors, plural, one {# Fehlerantwort} other {# Fehlerantworten}}',
    'Status measured for {measured, number} of {total, plural, one {# example} other {# examples}} · {errors, plural, one {# error response} other {# error responses}}',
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
