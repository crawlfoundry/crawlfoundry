// Search volume of one town beside the national figures.
export const localVolumeMessages = {
  lvPlace: ['Ort für Suchvolumen', 'Place for search volume'],
  lvOnly: ['Nur {name}', '{name} only'],
  lvRegion: ['Land und Sprache', 'Country and language'],
  lvNoPlace: ['Ohne Ort', 'Without a place'],
  lvGone: ['Ort nicht mehr verfügbar', 'Place no longer available'],
  lvOpen: ['Nicht abgerufen', 'Not loaded'],
  lvUnfit: ['Nicht abrufbar', 'Cannot be requested'],
  lvUnfitHint: [
    'Google nimmt dieses Keyword nicht an, zum Beispiel wegen eines Sonderzeichens, mehr als 80 Zeichen oder mehr als 10 Wörtern.',
    'Google does not accept this keyword, for example because of a special character, more than 80 characters or more than 10 words.',
  ],
  lvRetired: [
    'Für {place} gibt es keine neuen Werte mehr. Vorhandene bleiben erhalten.',
    'There are no new values for {place} any more. Existing ones are kept.',
  ],
  lvNoAccount: [
    'Suchvolumen vor Ort lässt sich hier nicht laden, weil dafür kein Datenzugang eingerichtet ist.',
    'Local search volume cannot be loaded here because no data access is set up for it.',
  ],
  lvNoSale: [
    'Suchvolumen vor Ort wird hier derzeit nicht verkauft.',
    'Local search volume is currently not on sale here.',
  ],
  lvLoading: ['Wird abgerufen', 'Loading'],
  lvNone: ['Kein lokaler Wert', 'No local value'],
  lvNoneHint: [
    'Google nennt für {place} kein Suchvolumen.',
    'Google names no search volume for {place}.',
  ],
  lvOmitted: ['Nur ähnliche Schreibweise', 'Similar spelling only'],
  lvOmittedHint: [
    'Google beantwortet dieses Keyword nur zusammen mit einer ähnlichen Schreibweise.',
    'Google answers this keyword only together with a similar spelling.',
  ],
  lvShared: ['geteilt', 'shared'],
  lvSharedHint: [
    'Gemeinsamer Wert mit {count, plural, one {# Keyword} other {# Keywords}}, zählt in der Summe einmal',
    'Shared value with {count, plural, one {# keyword} other {# keywords}}, counted once in the total',
  ],
  lvCoverage: [
    '{known} von {total} abgerufen, gemeinsame Werte zählen einmal',
    '{known} of {total} loaded, shared values count once',
  ],
  lvSince: [
    'Suchvolumen {place}, älteste Werte vom {date}.',
    'Search volume {place}, oldest values from {date}.',
  ],
  lvUsd: [
    'Wähle einen Klickpreis mit Tab, um den Originalpreis zu sehen.',
    'Focus a click price to see the original amount.',
  ],
  lvState: ['Stand vor Ort', 'Local state'],
  lvCpc: ['Klickpreis vor Ort', 'Local click price'],
  lvAt: ['Werte vor Ort vom', 'Local values from'],
  lvKnown: ['Vorhanden', 'Available'],
  lvNational: ['Nationale Daten', 'National data'],
  lvVolume: ['Volumen {place}', 'Volume {place}'],
  lvLoad: ['{count} für {place} laden', 'Load {count} for {place}'],
  lvBusy: ['{place} wird geladen', 'Loading {place}'],
  lvAction: ['Suchvolumen vor Ort laden', 'Load local search volume'],
  lvActionShort: ['Volumen vor Ort', 'Local volume'],
  lvTitle: ['Suchvolumen vor Ort', 'Local search volume'],
  lvBuying: [
    'Suchvolumen für {count, plural, one {ein Keyword} other {# Keywords}} in {place}',
    'Search volume for {count, plural, one {one keyword} other {# keywords}} in {place}',
  ],
  lvBuyingHint: ['Monatswerte und Klickpreis von Google', 'Monthly values and click price from Google'],
  lvLine: ['Abruf, bis 1.000 Keywords', 'Request, up to 1,000 keywords'],
  lvStored: [
    'Vorhanden seit {date} · {count, plural, one {ein Keyword} other {# Keywords}}',
    'Available since {date} · {count, plural, one {one keyword} other {# keywords}}',
  ],
  lvRest: [
    '{count, plural, one {Ein weiteres Keyword bleibt} other {# weitere Keywords bleiben}} danach offen. Die meistgesuchten kommen zuerst.',
    '{count, plural, one {One more keyword stays} other {# more keywords stay}} open after this. The most searched come first.',
  ],
  lvOneAtATime: [
    'Für {place} läuft schon ein Abruf. Der nächste ist möglich, sobald er fertig ist.',
    'A request for {place} is already running. The next one is possible as soon as it is done.',
  ],
  lvNoBalance: [
    'Das Guthaben reicht für diesen Abruf nicht. Verfügbar sind {rest}.',
    'The balance is too low for this request. {rest} are available.',
  ],
  lvNoLimit: [
    'Ein Ausgabenlimit lässt diesen Abruf gerade nicht zu. Übrig sind {rest}.',
    'A spending limit does not allow this request right now. {rest} are left.',
  ],
  lvWaiting: [
    '{count, plural, one {Ein Keyword ist} other {# Keywords sind}} schon in einem laufenden Abruf.',
    '{count, plural, one {One keyword is} other {# keywords are}} part of a running request.',
  ],
  lvRefused: [
    '{count, plural, one {Ein Keyword ist} other {# Keywords sind}} nicht abrufbar: {names}',
    '{count, plural, one {One keyword cannot} other {# keywords cannot}} be requested: {names}',
  ],
  lvOther: [
    '{count, plural, one {Ein Keyword gehört} other {# Keywords gehören}} zu einem anderen Land oder einer anderen Sprache.',
    '{count, plural, one {One keyword belongs} other {# keywords belong}} to another country or language.',
  ],
  lvNothing: ['Es ist nichts zu laden.', 'There is nothing to load.'],
  lvNothingHint: [
    'Alle abrufbaren Keywords sind vorhanden oder schon unterwegs.',
    'All keywords that can be requested are available or on their way.',
  ],
  lvBilled: [
    'Der Abruf wird auch berechnet, wenn Google für den Ort keine oder nur teilweise Werte hat.',
    'The request is charged even if Google has no values or only some for the place.',
  ],
  lvLost: [
    'Geht die Antwort verloren, berechnet der Anbieter den Abruf trotzdem. Er wird nie ungefragt wiederholt.',
    'If the answer gets lost, the provider still bills the request. It is never repeated without asking.',
  ],
  lvPlayed: ['Testbetrieb, es entstehen keine Kosten.', 'Test mode, there are no costs.'],
  lvBuy: ['Für {price} laden', 'Load for {price}'],
  lvTooMany: [
    'Höchstens 1.000 Keywords je Abruf. Grenze die Auswahl mit einem Filter ein.',
    'At most 1,000 keywords per request. Narrow the selection with a filter.',
  ],
  lvStarted: ['Suchvolumen für {place} wird geladen.', 'Loading search volume for {place}.'],
  lvUnclear: ['Der Abruf für {place} ist noch ungeklärt', 'The request for {place} is still unclear'],
  lvUnclearHint: [
    'Wir suchen den Beleg beim Anbieter. Höchstens {price} bleiben bis dahin reserviert. Es wird nichts erneut bestellt.',
    'We are looking for the receipt at the provider. Up to {price} stay reserved until then. Nothing is ordered again.',
  ],
  lvFailed: ['{place} konnte nicht geladen werden', '{place} could not be loaded'],
  lvFailedHint: ['Es wurde nichts berechnet.', 'Nothing was charged.'],
  lvUnread: ['Die Antwort für {place} fehlt', 'The answer for {place} is missing'],
  lvPartly: [
    '{count, plural, one {Ein Keyword} other {# Keywords}} ohne eigenen Wert in {place}',
    '{count, plural, one {One keyword} other {# keywords}} without a value of their own in {place}',
  ],
  lvPartlyNone: ['{count} ohne lokalen Wert', '{count} without a local value'],
  lvPartlySimilar: ['{count} nur mit ähnlicher Schreibweise', '{count} with a similar spelling only'],
  lvPartlyMissing: ['{count} nicht geliefert', '{count} not delivered'],
  lvPartlyPrice: ['Der Abruf hat insgesamt {price} gekostet.', 'The request cost {price} in total.'],
  lvPartlyOpen: [
    'Nicht gelieferte Keywords gelten weiter als nicht abgerufen.',
    'Keywords that were not delivered still count as not loaded.',
  ],
  lvTariff: [
    'Der Datenzugang erlaubt diesen Abruf nicht. Der Betreiber muss ihn prüfen.',
    'The data access does not allow this request. The operator has to check it.',
  ],
  lvBalance: [
    'Das Guthaben beim Datenanbieter reicht nicht. Der Betreiber muss es aufladen.',
    'The balance at the data provider is too low. The operator has to top it up.',
  ],
  lvAccount: [
    'Der Datenanbieter lehnt den Zugang ab. Der Betreiber muss ihn prüfen.',
    'The data provider refuses the access. The operator has to check it.',
  ],
  lvTry: [
    'Der Datenanbieter war nicht erreichbar. Versuch es später erneut.',
    'The data provider was not available. Try again later.',
  ],
  lvRevoked: [
    'Der Zugriff auf diese Website hat sich vor dem Abruf geändert.',
    'The access to this website changed before the request.',
  ],
  lvRejected: ['Der Datenanbieter hat den Abruf abgelehnt.', 'The data provider rejected the request.'],
} as const
