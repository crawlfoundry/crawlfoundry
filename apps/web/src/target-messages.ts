// Texts for one folder or page of a domain, in the domain overview and the backlinks.
export const targetMessages = {
  tgField: ['Domain, Ordner oder Seite', 'Domain, folder or page'],
  tgScope: ['Umfang', 'Scope'],
  tgDomain: ['Ganze Domain mit Subdomains', 'Whole domain with subdomains'],
  tgHost: ['Nur {domain}', 'Only {domain}'],
  tgFolder: ['Ordner {path}', 'Folder {path}'],
  tgPage: ['Nur die Seite {path}', 'Only the page {path}'],
  tgHome: ['Nur die Startseite', 'Only the home page'],
  tgHostShort: ['nur Hostname', 'host name only'],
  tgDropped: ['Parameter und Anker zählen nicht mit.', 'Parameters and anchors do not count.'],
  tgRefused: [
    'Für {path} gibt es keine Daten. Wähle einen öffentlichen Ordner oder eine öffentliche Seite.',
    'There is no data for {path}. Choose a public folder or a public page.',
  ],
  tgWhole: ['Ganze Domain', 'Whole domain'],
  tgBack: ['{target} · Zurück zur ganzen Domain', '{target} · Back to the whole domain'],
  tgOf: ['{count} von {loaded}', '{count} of {loaded}'],
  tgOfLoaded: [
    '{count} von {loaded} geladenen, {total} insgesamt',
    '{count} of {loaded} loaded, {total} in total',
  ],
  tgOfSaved: ['{count} von {loaded} geladenen', '{count} of {loaded} loaded'],
  tgFromLinks: ['aus {loaded} gespeicherten Links', 'from {loaded} saved links'],
  tgFromLinksOf: [
    'aus {loaded} geladenen Links, {total} insgesamt',
    'from {loaded} loaded links, {total} in total',
  ],
  tgAtLeast: ['mindestens {value}', 'at least {value}'],
  tgFigures: ['Kennzahlen', 'Key figures'],
  tgNoKeywords: ['Keine Keywords', 'No keywords'],
  tgNoPages: ['Keine Seiten', 'No pages'],
  tgNoLinks: ['Keine Links', 'No links'],
  tgNoneKeywords: [
    'Keine Treffer in den gespeicherten {count} Keywords',
    'No matches in the saved {count} keywords',
  ],
  tgNonePages: [
    'Keine Treffer in den gespeicherten {count} Seiten',
    'No matches in the saved {count} pages',
  ],
  tgCutPages: [
    'Gespeicherte Seiten ohne vollständige Adresse: {count}',
    'Saved pages without a full address: {count}',
  ],
  tgNoneLinks: [
    'Keine Treffer in den gespeicherten {count} Links',
    'No matches in the saved {count} links',
  ],
  tgNeedsLinks: [
    'Für Ordner und Seiten braucht diese Liste gespeicherte Links der Domain.',
    'For folders and pages this list needs saved links of the domain.',
  ],
  tgKeywordList: ['Keywords eines Teils', 'Keywords of a part'],
  tgPageList: ['Seiten eines Teils', 'Pages of a part'],
  tgReferrerList: ['Verweisende Domains eines Teils', 'Referring domains of a part'],
  tgLinkList: ['Backlinks eines Teils', 'Backlinks of a part'],
  tgListHint: [
    'Nur Zeilen des gewählten Teils von {domain}.',
    'Only rows of the chosen part of {domain}.',
  ],
  tgReferrerListHint: [
    'Der stärkste Link je verweisender Domain auf den gewählten Teil von {domain}.',
    'The strongest link of each referring domain to the chosen part of {domain}.',
  ],
  tgAll: ['{count} abgerufen, vollständig', '{count} fetched, complete'],
  tgSome: ['{count} abgerufen, weitere möglich', '{count} fetched, more possible'],
  tgSomeOf: ['{count} von {total} abgerufen', '{count} of {total} fetched'],
  tgOnePerDomain: ['der stärkste Link je Domain', 'the strongest link of each domain'],
  tgNewText: [
    'Neu heißt: in den letzten {count} Tagen zuerst gesehen.',
    'New means first seen in the last {count} days.',
  ],
  tgFetchHint: [
    'Ruft nur Listen dieses Teils ab. Vor dem Kauf siehst du jede Position mit Preis.',
    'Fetches only lists of this part. You see every item with its price before buying.',
  ],
  tgClosed: ['Nicht freigegeben', 'Not released'],
  tgWithheld: [
    'Diese Liste ist gespeichert, ihre Anzeige ist aber gerade nicht freigegeben. Der Betreiber kann das klären. Ein neuer Abruf kostet noch einmal.',
    'This list is saved, but showing it is not released right now. The operator can sort this out. Another fetch is charged again.',
  ],
  tgRemove: ['Liste löschen', 'Delete list'],
  tgRemoveText: [
    'Die Linklisten für {target} vom {date} liegen danach 30 Tage im Papierkorb und werden dann endgültig gelöscht. Die Listen der ganzen Domain bleiben. Bezahlte Abrufe werden nicht erstattet.',
    'The link lists for {target} of {date} stay in the trash for 30 days and are then deleted for good. The lists of the whole domain stay. Paid fetches are not refunded.',
  ],
  tgShowWhole: ['Ganze Domain zeigen', 'Show the whole domain'],
  tgMovesInfo: [
    'Aus den geladenen Keywords. Verlorene lassen sich keinem Ordner zuordnen.',
    'From the loaded keywords. Lost ones cannot be assigned to a folder.',
  ],
} as const
