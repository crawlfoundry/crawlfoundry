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
  cancelled: ['Der Aufruf wurde abgebrochen.', 'The call was cancelled.'],
  noAnswer: [
    'Diese Antwort lässt sich nicht als Anzeige zeigen. Der Text im Gespräch ist vollständig.',
    'This answer cannot be shown as a display. The text in the chat is complete.',
  ],
  sourceEntered: ['selbst eingetragen', 'entered by hand'],
  sourcePurchased: ['gekaufte Daten', 'purchased data'],
  sourceSearchConsole: ['Google Search Console', 'Google Search Console'],
  sourceAnalytics: ['Besuchermessung', 'visitor analytics'],
  sourceCrawl: ['Website-Prüfung', 'website crawl'],
  sourceChrome: ['echte Besuche mit Chrome', 'real visits with Chrome'],
  sourceBing: ['Bing Webmaster Tools', 'Bing Webmaster Tools'],
  sourceCalculated: ['berechnet', 'calculated'],
  sourceMixed: ['mehrere Quellen', 'several sources'],
  covered: [
    '{known, number} von {total, number} mit Wert',
    '{known, number} of {total, number} with a value',
  ],
  missingNotMeasured: [
    'Leere Felder hat noch niemand gemessen.',
    'Nobody has measured the empty fields yet.',
  ],
  missingNotConnected: [
    'Für leere Felder fehlt die verbundene Quelle.',
    'The source of the empty fields is not connected.',
  ],
  missingNotShared: [
    'Gekaufte Werte dürfen die App hier nicht verlassen und bleiben leer.',
    'Purchased values may not leave the app here and stay empty.',
  ],
  missingNoRight: [
    'Leere Bereiche darf diese Verbindung nicht lesen.',
    'This connection may not read the empty areas.',
  ],
  missingExpired: ['Ältere Einzelheiten sind abgelaufen.', 'Older details have expired.'],
  missingNotDelivered: [
    'Leere Felder hat der Datenanbieter nicht geliefert.',
    'The data provider did not deliver the empty fields.',
  ],
  missingNoComparison: [
    'Für einen Vergleich fehlt noch eine frühere Messung.',
    'An earlier measurement to compare with is still missing.',
  ],
  missingNothingFound: [
    'Leere Teile wurden gemessen, dort gibt es nichts zu zeigen.',
    'Empty parts were measured, there is nothing to show.',
  ],
  missingLeftOut: [
    'Leere Teile lässt die gewählte Einstellung weg.',
    'The chosen setting leaves the empty parts out.',
  ],
  failed: ['Das hat nicht geklappt.', 'That did not work.'],
  failedForbidden: [
    'Diese Verbindung darf das nicht. Ändern lässt sich das in der App unter Agenten.',
    'This connection may not do that. Change it in the app under Agents.',
  ],
  failedConflict: [
    'Der Stand hat sich inzwischen geändert. Bitte neu laden.',
    'The state has changed in the meantime. Please load it again.',
  ],
  failedLimit: ['Eine Grenze ist erreicht.', 'A limit is reached.'],
  failedLater: [
    'Gerade nicht möglich. Bitte gleich noch einmal versuchen.',
    'Not possible right now. Please try again in a moment.',
  ],
  failedMissing: ['Der Eintrag ist nicht mehr da.', 'The entry is no longer there.'],
  reference: ['Kennung {id}', 'Reference {id}'],
  back: ['Zurück', 'Back'],
  more: ['Weitere laden', 'Load more'],
  period: ['Zeitraum', 'Period'],
  month: ['1 Monat', '1 month'],
  quarter: ['3 Monate', '3 months'],
  year: ['12 Monate', '12 months'],
  textOnly: [
    'Diese Antwort steht vollständig als Text im Gespräch.',
    'This answer is complete as text in the chat.',
  ],
} as const satisfies Words
export type CommonWord = keyof typeof commonWords
// Why a single part is empty. Only for displays that say so in its place, see reasonText.
export const whyWords = {
  whyNotMeasured: ['Noch nicht gemessen.', 'Not measured yet.'],
  whyNotConnected: ['Die Quelle ist nicht verbunden.', 'The source is not connected.'],
  whyNotShared: ['Gekaufte Werte bleiben hier in der App.', 'Purchased values stay in the app here.'],
  whyNoComparison: ['Es fehlt eine frühere Messung.', 'There is no earlier measurement.'],
  whyNoRight: ['Diese Verbindung darf hier nicht lesen.', 'This connection may not read this.'],
  whyExpired: ['Die Einzelheiten sind abgelaufen.', 'The details have expired.'],
  whyNotDelivered: ['Der Datenanbieter hat nichts geliefert.', 'The data provider delivered nothing.'],
  whyNothingFound: ['Hier gibt es nichts zu zeigen.', 'There is nothing to show here.'],
  whyLeftOut: ['Die gewählte Einstellung lässt das weg.', 'The chosen setting leaves this out.'],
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
