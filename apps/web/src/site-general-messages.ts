// The general page of a website: its details, edited in the line, and its end.
export const siteGeneralMessages = {
  ssRowsHint: [
    'Klicke auf den Stift, um eine Angabe zu ändern.',
    'Click the pencil to change a detail.',
  ],
  ssChangeOf: ['{name} ändern', 'Change {name}'],
  ssName: ['Name', 'Name'],
  ssMarket: ['Markt', 'Market'],
  ssCountry: ['Land', 'Country'],
  ssSaved: ['Gespeichert', 'Saved'],
  ssIdCopy: ['Website-ID kopieren', 'Copy website ID'],
  ssOrgIdCopy: ['Organisations-ID kopieren', 'Copy organization ID'],
  ssAddressTip: [
    'Steht in jedem Link zu dieser Website. Alte Links leiten weiter. Änderbar alle 30 Tage, eine Korrektur geht innerhalb von 60 Minuten.',
    'Part of every link to this website. Old links redirect. Can change every 30 days, with one correction within 60 minutes.',
  ],
  ssAddressCopy: ['Link zur Website kopieren', 'Copy link to the website'],
  ssAddressLocked: [
    'Geändert am {last}, wieder änderbar ab {next}.',
    'Changed on {last}, can change again from {next}.',
  ],
  ssAddressAfter: [
    'Danach erst ab {date} wieder änderbar.',
    'After that, it can change again from {date}.',
  ],
  ssAddressSaved: [
    'Adresse geändert. Alte Links leiten weiter.',
    'Address changed. Old links redirect.',
  ],
  ssAreasHidden: [
    '{count, plural, one {# Bereich ausgeblendet} other {# Bereiche ausgeblendet}}',
    '{count, plural, one {# area hidden} other {# areas hidden}}',
  ],
  ssAreasAll: ['Alle Bereiche sichtbar', 'All areas shown'],
  ssEnd: ['Website abgeben oder beenden', 'Hand over or close the website'],
  ssArchiveText: [
    'Hält Abrufe und Kosten an. Alles bleibt lesbar.',
    'Stops requests and costs. Everything stays readable.',
  ],
  ssArchived: ['Archiviert', 'Archived'],
  ssArchivedText: [
    'Abrufe und Kosten sind angehalten. Alles ist lesbar.',
    'Requests and costs are stopped. Everything is readable.',
  ],
  ssArchivedWith: [
    'Liegt mit dem Kunden oder der Organisation im Archiv.',
    'In the archive together with its client or organization.',
  ],
} as const
