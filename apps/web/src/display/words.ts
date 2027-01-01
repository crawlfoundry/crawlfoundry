export type Locale = 'de' | 'en'
// German and English, like every catalog of the app. The build adds the entries of the
// app's own catalog a display asks for, so both use the same words.
export type Words = Record<string, readonly [string, string]>
export type Values = Record<string, string | number>

// Words every display shares.
export const commonWords = {
  openInApp: ['In der App öffnen', 'Open in the app'],
  asOf: ['Stand {date}', 'As of {date}'],
  unknown: ['unbekannt', 'unknown'],
  loading: ['Wird geladen', 'Loading'],
  cancelled: ['Aufruf abgebrochen.', 'Call cancelled.'],
  noAnswer: [
    'Keine Anzeige möglich. Die ganze Antwort steht im Chat.',
    'Cannot display this. See the full answer in the chat.',
  ],
  source_entered: ['selbst eingetragen', 'entered by hand'],
  source_purchased: ['gekaufte Daten', 'purchased data'],
  source_search_console: ['Google Search Console', 'Google Search Console'],
  source_analytics: ['Besuchermessung', 'visitor analytics'],
  source_crawl: ['Website-Prüfung', 'website crawl'],
  source_chrome: ['echte Besuche mit Chrome', 'real visits with Chrome'],
  source_bing: ['Bing Webmaster Tools', 'Bing Webmaster Tools'],
  source_calculated: ['berechnet', 'calculated'],
  source_mixed: ['mehrere Quellen', 'several sources'],
  covered: ['{known} von {total} mit Wert', '{known} of {total} with a value'],
  missing_not_measured: [
    'Leere Felder wurden noch nicht gemessen.',
    'Empty fields have not been measured yet.',
  ],
  missing_not_connected: [
    'Bei leeren Feldern fehlt die Verbindung zur Quelle.',
    'Empty fields lack a connected source.',
  ],
  missing_not_shared: [
    'Gekaufte Werte bleiben in der App. Diese Felder bleiben leer.',
    'Purchased values must stay in the app. Those fields stay empty.',
  ],
  missing_no_right: ['Kein Leserecht für leere Bereiche.', 'No read access to empty sections.'],
  missing_expired: ['Ältere Details sind abgelaufen.', 'Older details expired.'],
  missing_not_delivered: [
    'Für leere Felder lieferte der Anbieter nichts.',
    'The provider sent no data for empty fields.',
  ],
  missing_no_comparison: [
    'Zum Vergleich fehlt eine frühere Messung.',
    'No earlier measurement to compare.',
  ],
  missing_nothing_found: [
    'Leere Bereiche wurden geprüft und ergaben keine Treffer.',
    'Empty sections were checked and had no results.',
  ],
  missing_left_out: [
    'Leere Bereiche fehlen wegen der gewählten Einstellung.',
    'Your setting excludes the empty sections.',
  ],
  failed: ['Das hat nicht geklappt.', 'That did not work.'],
  failedForbidden: [
    'Das darf diese Verbindung nicht. Ändere die Rechte in der App unter Agenten.',
    'Access denied. Change permissions under Agents in the app.',
  ],
  failedConflict: ['Der Stand hat sich geändert. Lade neu.', 'Data changed. Reload.'],
  failedLimit: ['Eine Grenze ist erreicht.', 'A limit is reached.'],
  failedLater: ['Versuche es gleich noch mal.', 'Try again shortly.'],
  failedMissing: ['Eintrag nicht mehr da.', 'Entry no longer available.'],
  reference: ['Kennung {id}', 'Reference {id}'],
  back: ['Zurück', 'Back'],
  more: ['Weitere laden', 'Load more'],
  period: ['Zeitraum', 'Period'],
  month: ['1 Monat', '1 month'],
  quarter: ['3 Monate', '3 months'],
  year: ['12 Monate', '12 months'],
  textOnly: ['Die ganze Antwort steht im Chat.', 'See the full answer in the chat.'],
} as const satisfies Words
export type CommonWord = keyof typeof commonWords
// Why a single part is empty. Only for displays that say so in its place, see reasonText.
export const whyWords = {
  why_not_measured: ['Noch nicht gemessen.', 'Not measured yet.'],
  why_not_connected: ['Die Quelle ist nicht verbunden.', 'The source is not connected.'],
  why_not_shared: ['Gekaufte Werte bleiben hier in der App.', 'Purchased values stay in the app here.'],
  why_no_comparison: ['Es fehlt eine frühere Messung.', 'There is no earlier measurement.'],
  why_no_right: ['Diese Verbindung darf hier nicht lesen.', 'This connection may not read this.'],
  why_expired: ['Die Einzelheiten sind abgelaufen.', 'The details have expired.'],
  why_not_delivered: ['Der Datenanbieter hat nichts geliefert.', 'The data provider delivered nothing.'],
  why_nothing_found: ['Hier gibt es nichts zu zeigen.', 'There is nothing to show here.'],
  why_left_out: ['Die gewählte Einstellung lässt das weg.', 'The chosen setting leaves this out.'],
} as const satisfies Words

const field = /\s*(\w+)\s*(?:,\s*(\w+)\s*(,)?)?/y
const option = /\s*(=?\w+)\s*\{/y

// Reads what the catalogs use of the ICU message format: {name}, {count, number} and
// {count, plural, one {…} other {…}}. The library behind the app is larger than a display
// may be.
export function fill(text: string, values: Values, locale: Locale): string {
  const digits = new Intl.NumberFormat(locale)
  const show = (value: string | number | undefined) =>
    typeof value === 'number' ? digits.format(value) : (value ?? '')
  let at = 0
  function read(pattern: RegExp) {
    pattern.lastIndex = at
    const found = pattern.exec(text)
    if (found) at = pattern.lastIndex
    return found
  }
  function plural(count: number): string {
    const chosen = new Map<string, string>()
    for (let found = read(option); found; found = read(option)) {
      chosen.set(found[1] ?? '', message(count))
      at++
    }
    const rule = new Intl.PluralRules(locale).select(count)
    return chosen.get('=' + String(count)) ?? chosen.get(rule) ?? chosen.get('other') ?? ''
  }
  function message(count?: number): string {
    let result = ''
    while (at < text.length && text[at] !== '}') {
      const sign = text[at++] ?? ''
      if (sign === '#' && count !== undefined) result += show(count)
      else if (sign !== '{') result += sign
      else {
        const [, name = '', kind] = read(field) ?? []
        const value = values[name]
        result += kind === 'plural' ? plural(Number(value)) : show(value)
        while (at < text.length && text[at] !== '}') at++
        at++
      }
    }
    return result
  }
  return message()
}
