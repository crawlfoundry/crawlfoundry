import type { NotificationListResponse } from '@crawlfoundry/contracts/automation'
import type { automation } from '@crawlfoundry/database'
import type { AlertDetail } from './automation-alerts.ts'

// In-app notifications. Every recipient reads their own language, German is the default.
export type Language = 'de' | 'en'
export type Words = Record<Language, string>
export type Message = (language: Language) => { title: string; message: string }

const mailMessages = {
  de: {
    upgrade: ['Nach der Aktualisierung wurde diese E-Mail nicht verschickt', 'Lies den Alarm hier.'],
    confirmation: ['E-Mail bestätigen', 'Bestätige in deiner E-Mail, dass du Alarme erhalten möchtest.'],
    expired: ['Bestätigung fehlt', 'Bestätige die E-Mail für künftige Alarme.'],
    timeout: ['E-Mail nach zwei Tagen verfallen', 'Prüfe deine Verbindung.'],
    unavailable: ['E-Mail nicht zugestellt', 'Prüfe deine Einstellungen.'],
  },
  en: {
    upgrade: ['This email was skipped after an update', 'Read the alert here.'],
    confirmation: ['Confirm email', 'Confirm in your email that you want to receive alerts.'],
    expired: ['Confirmation missing', 'Confirm the email for future alerts.'],
    timeout: ['Email expired after two days', 'Check your connection.'],
    unavailable: ['Email not delivered', 'Check your settings.'],
  },
} as const

export function notificationPage(
  page: automation.NotificationPage,
  bell = false,
): NotificationListResponse {
  return {
    unreadCount: page.unreadCount,
    items: page.items.map(({ mailStatus, mailLanguage, ...item }) => {
      if (!mailStatus) return item
      const [status, action] = mailMessages[mailLanguage][mailStatus]
      // The bell shows the schedule label even for locally formatted threshold events.
      return {
        ...item,
        scheduleName: bell ? status + ' · ' + item.scheduleName : item.scheduleName,
        message: item.message + ' ' + status + '. ' + action,
      }
    }),
  }
}

// Why a scheduled run did not start.
const reasons: Record<string, Words> = {
  crawl_scope_invalid: {
    de: 'Der Crawl konnte mit dieser Auswahl nicht starten. Prüfe Seitenlimit, Pfade und Liste im Zeitplan.',
    en: 'The crawl could not start with this selection. Check the page limit, paths and list in the schedule.',
  },
  site_busy: {
    de: 'Für die Website lief bereits ein Crawl. Der Termin wurde übersprungen.',
    en: 'A crawl of the website was already running. The date was skipped.',
  },
  creator_permission: {
    de: 'Die Person, die den Zeitplan angelegt hat, darf auf dieser Website keine Crawls mehr starten. Der Zeitplan ist pausiert.',
    en: 'The person who created the schedule may no longer start crawls on this website. The schedule is paused.',
  },
  agent_access: {
    de: 'Die Verbindung, die den Zeitplan eingerichtet hat, darf auf dieser Website nicht mehr einkaufen. Der Zeitplan ist pausiert. Setze ihn selbst fort, wenn er weiterlaufen soll.',
    en: 'The connection that set up the schedule may no longer buy on this website. The schedule is paused. Resume it yourself if it should go on.',
  },
  agent_budget: {
    de: 'Das Budget der Verbindung, die den Zeitplan eingerichtet hat, ist pausiert oder reicht je Lauf nicht mehr. Der Termin wurde übersprungen.',
    en: 'The budget of the connection that set up the schedule is paused or no longer covers a run. The date was skipped.',
  },
  crawl_limit: {
    de: 'Das Tageslimit für Crawls dieser Website ist erreicht.',
    en: 'The daily limit for crawls of this website is reached.',
  },
  no_price: {
    de: 'Für diesen Abruf gibt es gerade keinen gültigen Preis. Prüfe den Anbieter in den Einstellungen.',
    en: 'There is no valid price for this request right now. Check the provider in the settings.',
  },
  order_unresolved: {
    de: 'Eine frühere Bestellung derselben Daten ist noch ungeklärt. Kläre sie unter Käufe, dann läuft der Zeitplan weiter.',
    en: 'An earlier order of the same data is still unresolved. Settle it under Purchases and the schedule goes on.',
  },
  crawler_offline: {
    de: 'Der Crawler war zwei Stunden lang nicht erreichbar.',
    en: 'The crawler could not be reached for two hours.',
  },
  budget_counter_exceeded: {
    de: 'Ein Crawl-Budget der Website oder des Kontos ist ausgeschöpft.',
    en: 'A crawl budget of the website or the account is used up.',
  },
  site_unavailable: {
    de: 'Die Website kann nicht gecrawlt werden.',
    en: 'The website cannot be crawled.',
  },
  site_quota_exceeded: {
    de: 'Das Monatskontingent dieser Website ist erreicht.',
    en: 'The monthly quota of this website is reached.',
  },
  account_quota_exceeded: {
    de: 'Das Monatskontingent des Kontos ist erreicht.',
    en: 'The monthly quota of the account is reached.',
  },
  no_prompts: {
    de: 'Es gibt keine beobachteten Fragen mehr.',
    en: 'There are no tracked questions left.',
  },
  no_answers: {
    de: 'Kein Anbieter hat eine Antwort geliefert. Berechnet wurde nichts, was nicht geliefert wurde.',
    en: 'No provider delivered an answer. Nothing was charged that was not delivered.',
  },
  removed: { de: 'Der Lauf wurde entfernt.', en: 'The run was removed.' },
  index_off: {
    de: 'Der Google-Index dieser Website wird nicht überwacht.',
    en: 'The Google index of this website is not watched.',
  },
  run_cap_exceeded: {
    de: 'Der erwartete Preis liegt über dem Höchstbetrag je Lauf. Passe den Zeitplan an, dann läuft er weiter.',
    en: 'The expected price is above the limit per run. Adjust the schedule and it goes on.',
  },
  month_cap_exceeded: {
    de: 'Der Höchstbetrag für diesen Monat reicht für keinen vollständigen Lauf mehr.',
    en: 'The limit for this month does not cover another complete run.',
  },
  total_cap_exceeded: {
    de: 'Der bestätigte Höchstbetrag insgesamt reicht für keinen vollständigen Lauf mehr. Bestätige den Zeitplan neu, dann läuft er weiter.',
    en: 'The confirmed total does not cover another complete run. Confirm the schedule again and it goes on.',
  },
  prices_unavailable: {
    de: 'Die Preise sind gerade nicht abrufbar. Dir wurde nichts berechnet. Beim nächsten Abruf versuchen wir es automatisch erneut.',
    en: 'Prices are unavailable right now. You were not charged. We’ll retry automatically at the next check.',
  },
  price_changed: {
    de: 'Die Preise haben sich geändert. Bestätige den Zeitplan mit den neuen Preisen.',
    en: 'The prices have changed. Confirm the schedule with the new prices.',
  },
  sale_closed: {
    de: 'Der Verkauf für die gewählten Anbieter ist gerade gesperrt. Es wurde nichts berechnet. Sobald er wieder offen ist, läuft der Zeitplan weiter.',
    en: 'The chosen providers are not on sale right now. Nothing was charged. The schedule goes on as soon as they are.',
  },
  account_changed: {
    de: 'Die Antworten aus den Apps kämen jetzt aus einem anderen Konto. Bestätige den Zeitplan neu, dann läuft er weiter.',
    en: 'The answers from the apps would now come from another account. Confirm the schedule again and it goes on.',
  },
  insufficient_balance: {
    de: 'Das Guthaben reichte für diesen Termin nicht. Lade es auf, dann läuft der Zeitplan weiter.',
    en: 'The balance did not cover this date. Top it up and the schedule goes on.',
  },
  denied: {
    de: 'Das Guthaben oder ein Kostenlimit reicht nicht aus.',
    en: 'The balance or a spending limit is not enough.',
  },
  permission: {
    de: 'Der Bereich KI-Sichtbarkeit ist für diese Website ausgeschaltet.',
    en: 'AI visibility is switched off for this website.',
  },
}
export function reasonText(reason: string | null, language: Language) {
  const known = reason && reasons[reason]
  if (known) return known[language]
  return language === 'de' ? `Grund: ${reason ?? 'unbekannt'}.` : `Reason: ${reason ?? 'unknown'}.`
}

const titles = {
  quota: { de: 'Kontingent erreicht', en: 'Quota reached' },
  budget: { de: 'Kostenlimit oder Guthaben erreicht', en: 'Spending limit or balance reached' },
  paused: { de: 'Zeitplan pausiert', en: 'Schedule paused' },
  notStarted: { de: 'Ausführung fehlgeschlagen', en: 'Run failed' },
  started: { de: 'Abgeschlossen', en: 'Finished' },
  finished: { de: 'Lauf abgeschlossen', en: 'Run finished' },
  failed: { de: 'Lauf fehlgeschlagen', en: 'Run failed' },
  threshold: { de: 'Schwellenwert erreicht', en: 'Threshold reached' },
  low: { de: 'Budget niedrig', en: 'Budget low' },
} satisfies Record<string, Words>
// The name of the schedule leads every title.
export const words =
  (schedule: string, title: keyof typeof titles, message: (language: Language) => string): Message =>
  (language) => ({ title: `${schedule}: ${titles[title][language]}`, message: message(language) })

const low = {
  balance: {
    de: 'Das Guthaben des Kontos ist fast aufgebraucht.',
    en: 'The balance of the account is almost used up.',
  },
  cap: {
    de: 'Das Monatslimit dieses Zeitplans ist zu mindestens 80 Prozent verbraucht.',
    en: 'At least 80 percent of the monthly limit of this schedule is used.',
  },
  quota: {
    de: 'Das Monatskontingent für geplante Site Audits ist zu mindestens 80 Prozent verbraucht.',
    en: 'At least 80 percent of the monthly quota for scheduled site audits is used.',
  },
}
export const lowText = (keys: readonly (keyof typeof low)[], language: Language) =>
  keys.map((key) => low[key][language]).join(' ')

const lostExcerpt = {
  de: ' Die Verlustliste ist nur ein Auszug.',
  en: ' The loss list is only an excerpt.',
}

export function finishedText(
  outcome: {
    cents: number
    partial: boolean
    lostPartial: boolean
    lostMissing: boolean
    noComparison: boolean
    unchecked: boolean
  },
  language: Language,
) {
  const { cents, partial, lostPartial, lostMissing, noComparison, unchecked } = outcome
  if (language === 'de')
    return (
      `Automatisierter Lauf beendet (${cents} Cent).` +
      (partial ? ' Die Liste der verweisenden Domains ist nur ein Auszug.' : '') +
      (lostPartial ? lostExcerpt.de : '') +
      (lostMissing ? ' Die zusätzliche Verlustliste fehlt.' : '') +
      (noComparison ? ' Ein Vergleich war nicht möglich.' : '') +
      (unchecked ? ' Seit dem letzten Lauf wurde keine Seite geprüft.' : '')
    )
  return (
    `Scheduled run finished (${cents} cents).` +
    (partial ? ' The list of referring domains is only an excerpt.' : '') +
    (lostPartial ? lostExcerpt.en : '') +
    (lostMissing ? ' The extra loss list is missing.' : '') +
    (noComparison ? ' A comparison was not possible.' : '') +
    (unchecked ? ' No page has been checked since the last run.' : '')
  )
}
export const failedText = (reason: string | null, language: Language) =>
  language === 'de'
    ? `Automatisierter Lauf fehlgeschlagen (${reason ?? 'unbekannt'}).`
    : `Scheduled run failed (${reason ?? 'unknown'}).`

const stopped = {
  read: { de: 'lassen sich nicht mehr abrufen', en: 'can no longer be read' },
  late: { de: 'enthalten keine neuen Tage', en: 'bring no new days' },
  silent: { de: 'enthalten nur noch leere Tage', en: 'bring only empty days' },
}
const sources = {
  search: { de: 'Die Daten der Google-Suche', en: 'The data of Google Search' },
  visits: { de: 'Die Besucherdaten', en: 'The visitor data' },
}
const taskStates = {
  result_waiting: { de: 'Ergebnis prüfen', en: 'review the result' },
  question_open: { de: 'Frage beantworten', en: 'answer a question' },
  run_failed: { de: 'Lauf gescheitert', en: 'run failed' },
  not_live: { de: 'Änderung nicht live', en: 'change not live' },
}
const share = (value: number | undefined, language: Language) =>
  (value ?? 0).toLocaleString(language === 'de' ? 'de-DE' : 'en-GB', { maximumFractionDigits: 1 })
const listed = (count: number, shown: string[]) => {
  const rest = count - shown.length
  const rows = shown.join(', ')
  return {
    de: rows + (rest > 0 ? ` und ${rest} weitere` : ''),
    en: rows + (rest > 0 ? ` and ${rest} more` : ''),
  }
}
const change = ({ before, now }: AlertDetail) => ({
  de: `vorher ${share(before, 'de')}, jetzt ${share(now, 'de')}`,
  en: `${share(before, 'en')} before, ${share(now, 'en')} now`,
})
// The same sentence for every metric that only fell.
const fell =
  (de: string, en: string, unit = true) =>
  (detail: AlertDetail) => {
    const values = change(detail)
    return {
      de: `${de}: ${values.de}${unit ? ' Prozent' : ''}.`,
      en: `${en}: ${values.en}${unit ? ' percent' : ''}.`,
    }
  }
function linkText(
  { count = 0, domains = [], lostPartial, lostLinkCount }: AlertDetail,
  gained: boolean,
) {
  const rows = (word: string) =>
    listed(
      count,
      domains.map((row) => `${row.domain} (${word} ${row.authority})`),
    )
  if (lostLinkCount) {
    const de = lostLinkCount === 1 ? 'ein wichtiger Link' : `${lostLinkCount} wichtige Links`
    const en = lostLinkCount === 1 ? 'one important link' : `${lostLinkCount} important links`
    return {
      de: `Verloren · ${de} · ${rows('Autorität').de}.${lostPartial ? lostExcerpt.de : ''}`,
      en: `Lost ${en} · ${rows('authority').en}.${lostPartial ? lostExcerpt.en : ''}`,
    }
  }
  const de = count === 1 ? 'eine wichtige Domain' : `${count} wichtige Domains`
  const en = count === 1 ? 'one important domain' : `${count} important domains`
  return {
    de: `${gained ? 'Neu' : 'Verloren'} · ${de} · ${rows('Autorität').de}.${lostPartial ? lostExcerpt.de : ''}`,
    en: `${gained ? 'Gained' : 'Lost'} ${en} · ${rows('authority').en}.${lostPartial ? lostExcerpt.en : ''}`,
  }
}

const alerts: Record<AlertDetail['metric'], (detail: AlertDetail) => Words> = {
  errors_min: fell(
    'Mehr Fehler und Warnungen als erlaubt',
    'More errors and warnings than allowed',
    false,
  ),
  score_drop: fell(
    'Die Bewertung des Site Audits ist gefallen',
    'The site audit score has dropped',
    false,
  ),
  visibility_drop: fell('Die Sichtbarkeit ist gefallen', 'Visibility has dropped'),
  mentions_drop: fell(
    'KI-Antworten nennen die Website seltener',
    'AI answers name the website less often',
  ),
  voice_drop: fell(
    'Der Anteil an allen genannten Marken ist gefallen',
    'The share of all named brands has dropped',
  ),
  clicks_drop: fell(
    'Weniger Klicks aus der Google-Suche in sieben Tagen',
    'Fewer clicks from Google Search in seven days',
    false,
  ),
  visits_drop: fell('Weniger Besuche in sieben Tagen', 'Fewer visits in seven days', false),
  local_found_drop: fell(
    'Die Website wird im Raster an weniger Punkten gefunden',
    'The website is found at fewer points of the grid',
  ),
  local_top3_drop: fell(
    'Die Website steht im Raster an weniger Punkten unter den ersten 3',
    'The website is in the top 3 at fewer points of the grid',
  ),
  rank_drop({ count = 0, depth, keywords = [] }) {
    const rows = (outside: string) =>
      keywords.map((row) => `${row.phrase} (${row.before} → ${row.now ?? outside})`).join(', ')
    return {
      de: `${count === 1 ? 'Ein Keyword hat' : `${count} Keywords haben`} Plätze verloren: ${rows(`nicht unter den ersten ${depth}`)}.`,
      en: `${count === 1 ? 'One keyword has' : `${count} keywords have`} lost positions: ${rows(`not in the top ${depth}`)}.`,
    }
  },
  top10_lost({ count = 0, keywords = [] }) {
    const rows = (missing: string) =>
      listed(
        count,
        keywords.map((row) => `${row.phrase} (${row.before} → ${row.now ?? missing})`),
      )
    return {
      de: `${count === 1 ? 'Ein Keyword ist' : `${count} Keywords sind`} nicht mehr unter den ersten 10: ${rows('nicht gefunden').de}.`,
      en: `${count === 1 ? 'One keyword is' : `${count} keywords are`} no longer in the top 10: ${rows('not found').en}.`,
    }
  },
  target_changed({ count = 0, keywords = [] }) {
    const rows = listed(
      count,
      keywords.map((row) => `${row.phrase} (${row.page})`),
    )
    return {
      de: `Bei ${count === 1 ? 'einem Keyword' : `${count} Keywords`} erscheint eine andere Seite als die gewählte: ${rows.de}.`,
      en: `For ${count === 1 ? 'one keyword' : `${count} keywords`} another page than the chosen one appears: ${rows.en}.`,
    }
  },
  links_lost: (detail) => linkText(detail, false),
  links_gained: (detail) => linkText(detail, true),
  index_dropped({ count = 0, pages = [] }) {
    const rows = listed(
      count,
      pages.map(({ path }) => path),
    )
    return {
      de: `${count === 1 ? 'Eine Seite ist' : `${count} Seiten sind`} nicht mehr im Google-Index: ${rows.de}.`,
      en: `${count === 1 ? 'One page is' : `${count} pages are`} no longer in the Google index: ${rows.en}.`,
    }
  },
  citations_lost({ count = 0, pages = [] }) {
    const rows = listed(
      count,
      pages.map(({ path }) => path),
    )
    return {
      de: `KI-Antworten verlinken ${count === 1 ? 'eine eigene Seite' : `${count} eigene Seiten`} nicht mehr: ${rows.de}.`,
      en: `AI answers no longer link to ${count === 1 ? 'one of your pages' : `${count} of your pages`}: ${rows.en}.`,
    }
  },
  measurement_stopped({ at, source = 'search', cause = 'late' }) {
    const since = (locale: string) => new Date(at).toLocaleDateString(locale, { timeZone: 'UTC' })
    return {
      de: `${sources[source].de} ${stopped[cause].de}, seit ${since('de-DE')}.`,
      en: `${sources[source].en} ${stopped[cause].en}, since ${since('en-GB')}.`,
    }
  },
  tasks_waiting({ count = 0, tasks = [] }) {
    const rows = (word: string, language: Language) =>
      listed(
        count,
        tasks.map((row) => `${word} ${row.number} (${taskStates[row.kind][language]})`),
      )[language]
    return {
      de: `${count === 1 ? 'Eine Aufgabe wartet' : `${count} Aufgaben warten`} auf dich: ${rows('Nr.', 'de')}.`,
      en: `${count === 1 ? 'One task is' : `${count} tasks are`} waiting for you: ${rows('no.', 'en')}.`,
    }
  },
  budget_below_pct: () => ({
    de: 'Ein Schwellenwert wurde überschritten.',
    en: 'A threshold was crossed.',
  }),
}
// Summary for clients that do not read the detail.
export const alertText = (detail: AlertDetail, language: Language = 'de') =>
  alerts[detail.metric](detail)[language]
