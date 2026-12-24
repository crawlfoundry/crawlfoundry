// The choice of a town or region, shared by local search volume, rankings and Maps.
export const placeMessages = {
  plField: ['Stadt oder Region', 'Town or region'],
  plNotFound: ['Kein Ort mit diesem Namen gefunden.', 'No place with this name found.'],
  plLoading: ['Ortsliste wird geladen', 'Loading the list of places'],
  plLoadingHint: [
    'Das dauert meist unter einer Minute und kostet nichts.',
    'This usually takes less than a minute and is free.',
  ],
  plMissing: ['Die Ortsliste ist noch nicht geladen.', 'The list of places is not loaded yet.'],
  plMissingHint: [
    'Sie lädt, sobald eine Person mit Bearbeitungsrecht diese Auswahl öffnet.',
    'It loads as soon as someone who may edit opens this choice.',
  ],
  plBlockedAccount: [
    'Dafür braucht die Installation einen eigenen Datenzugang. Der Betreiber kann ihn einrichten.',
    'The installation needs its own data access for this. The operator can set it up.',
  ],
  plBlockedConnect: [
    'Die Daten kommen hier von Crawl Foundry, das diese Liste nicht weitergibt.',
    'The data comes from Crawl Foundry here, which does not pass on this list.',
  ],
  plStopped: ['Der Dienst für Marktdaten läuft nicht.', 'The market data service is not running.'],
  plStoppedHint: [
    'Ohne ihn kann die Ortsliste nicht geladen werden. Der Betreiber muss ihn auf dem Server starten.',
    'The list of places cannot be loaded without it. The operator has to start it on the server.',
  ],
  plFailed: ['Die Ortsliste konnte nicht geladen werden.', 'The list of places could not be loaded.'],
  plNoAnswer: ['Der Datenanbieter hat nicht geantwortet.', 'The data provider did not answer.'],
  plIncomplete: [
    'Die gelieferte Liste war unvollständig und wurde nicht übernommen.',
    'The delivered list was incomplete and was not used.',
  ],
  plAccount: [
    'Der Datenanbieter lehnt den Zugang ab. Der Betreiber muss ihn prüfen.',
    'The data provider refuses the access. The operator has to check it.',
  ],
  plRetryAt: ['Neuer Versuch ab {time} Uhr möglich.', 'You can try again from {time}.'],
  plCity: ['Stadt', 'City'],
  plCounty: ['Landkreis', 'County'],
  plState: ['Bundesland', 'State'],
  plRegion: ['Region', 'Region'],
  plProvince: ['Provinz', 'Province'],
  plCanton: ['Kanton', 'Canton'],
  plMunicipality: ['Gemeinde', 'Municipality'],
  plDistrict: ['Bezirk', 'District'],
  plNeighborhood: ['Stadtteil', 'Neighborhood'],
  plDepartment: ['Département', 'Department'],
  plAirport: ['Flughafen', 'Airport'],
  plUniversity: ['Hochschule', 'University'],
} as const
