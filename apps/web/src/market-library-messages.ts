export const marketLibraryMessages = {
  mlFindLinks: ['Passende Linkdaten suchen', 'Find matching link data'],
  mlFindDomain: ['Passende Domain-Daten suchen', 'Find matching domain data'],
  mlAddLinks: ['Linkdaten vom selben Tag', 'Link data from the same day'],
  mlAddDomain: ['Domain-Daten vom selben Tag', 'Domain data from the same day'],
  mlSingle: ['Nur erste Auswahl', 'Keep first selection only'],
  mlNoPair: [
    'Für diesen Tag und Markt liegen keine passenden Daten vor.',
    'No matching data for this date and market.',
  ],
  mlCompanion: ['Zweiten Messstand auswählen', 'Select a second snapshot'],
  mlPairInfo: [
    'Beide Messstände vom {date} bleiben für {site} getrennt abrufbar.',
    'Both snapshots from {date} stay available separately for {site}.',
  ],
  mlPairCost: [
    '{stored} gespeichert · {fresh} neu · 0 € Zusatzkosten',
    '{stored} saved · {fresh} new · €0 extra cost',
  ],
  mlSavePair: ['Auswahl übernehmen', 'Save selection'],
  mlOpenPair: ['Beide Messstände öffnen', 'Open both snapshots'],
  mlPairUnknown: [
    'Mindestens eine Bestätigung fehlt. Prüfe die Auswahl. Beim nächsten Versuch werden nur ausstehende Messstände übernommen.',
    'At least one receipt is missing. Check the selection. Only unsaved snapshots will be requested on retry.',
  ],
  mlDomain: ['Domain-Daten abrufen', 'Get domain data'],
  mlLinks: ['Linkdaten abrufen', 'Get link data'],
  mlAlternative: [
    'Prüfe zuerst die kostenlosen Optionen. Ein neuer Abruf beim kostenpflichtigen Anbieter braucht eine eigene Bestätigung.',
    'Check the free options first. A new request to the paid provider requires separate confirmation.',
  ],
  mlPreview: [
    'Die Preisprüfung ist kostenlos. Du entscheidest danach, ob du einmalig bestellst.',
    'Checking the price is free. You decide afterwards whether to place a one-time order.',
  ],
  mlOneDomain: ['1 Modul · Domain-Daten', '1 module · Domain data'],
  mlOneLinks: ['1 Modul · Linkdaten', '1 module · Link data'],
  mlRows: [
    'Bis zu {count, number} Zeilen für {site}. Keine automatische Aktualisierung.',
    'Up to {count, number} rows for {site}. No automatic refresh.',
  ],
  mlBalance: ['Heute verfügbar (UTC)', 'Available today (UTC)'],
  mlBase: ['Grundpreis für einen Abruf', 'One request'],
  mlPerRow: ['Zeilen × Einzelpreis', 'Rows × unit price'],
  mlEstimatedTotal: ['Geschätzte Gesamtkosten', 'Estimated total'],
  mlRate: ['Kurs des Betreibers', 'Operator exchange rate'],
  mlReserve: ['Reservierung im Tagesbudget', 'Daily budget reservation'],
  mlUsdBilling: [
    'Der Anbieter rechnet in USD direkt mit dir ab. Wir reservieren den Eurobetrag im Tagesbudget. Dein Guthaben bleibt unverändert.',
    'Your provider bills you directly in USD. We reserve the euro amount against your daily budget. Your balance stays unchanged.',
  ],
  mlNativeConsent: [
    'Mit der Bestätigung erlaubst du die Übermittlung der Domain und der benötigten Suchparameter an den Anbieter. Auch wenn sich die Daten nicht speichern lassen, können Kosten entstehen.',
    'By confirming, you agree to share the domain and required search parameters with the provider. Charges may apply even if the data cannot be saved.',
  ],
  mlBuyUsd: ['Abruf für ca. {price} bestätigen', 'Confirm request for about {price}'],
  mlReplayUsd: ['Bestätigung erneut senden · ca. {price}', 'Resend confirmation · about {price}'],
  mlCountryRanks: [
    'Der Abruf enthält nur landesweite organische Rankings.',
    'Only countrywide organic rankings are available.',
  ],
  mlAllLinks: [
    'Die Backlinks gelten für die gesamte Domain, unabhängig von Gerät und Land.',
    'Backlinks cover the entire domain, regardless of device and country.',
  ],
  mlCoverageArea: ['Abdeckung', 'Coverage'],
  mlWorldwide: ['Weltweit', 'Worldwide'],
  mlGlobalScope: [
    'Die Links stammen aus einem weltweiten Index. Die Marktauswahl schränkt sie nicht ein.',
    'The links come from a worldwide index. The selected market does not limit their coverage.',
  ],
  mlToday: [
    'Wähle einen Zeitraum, der das heutige Datum einschließt.',
    'Choose a period that includes today.',
  ],
  mlDesktop: ['Wähle Desktop als Gerät.', 'Select desktop as the device.'],
  mlNoArea: ['Entferne den Standortfilter.', 'Remove the location filter.'],
  mlNoWww: [
    'Für diese Adresse gibt es keine Marktdaten. Wähle eine andere Domain.',
    'There is no market data for this address. Choose another domain.',
  ],
  mlTestBudget: [
    'Wir simulieren den Abruf bei {host}. Die Kosten zählen zum Tageslimit und werden vom Testguthaben abgezogen.',
    'We simulate the request to {host}. The charge counts towards the daily limit and comes out of your test balance.',
  ],
  mlDirectBilling: [
    'Der Anbieter stellt dir den Abruf direkt in Rechnung. Dein Guthaben bleibt unverändert.',
    'The provider invoices you directly. Your balance stays unchanged.',
  ],
  mlOverBudget: [
    'Gerade nicht bestellbar. Entweder läuft auf dieser Website noch ein anderer Abruf, etwa eine Rankings-Messung, oder der Preis übersteigt das verbleibende Tages- oder Monatsbudget. Versuche es nach dem Ende des Abrufs erneut oder prüfe die Grenzen unter Guthaben.',
    'Not available to order right now. Either another request is still running for this website, such as a rankings measurement, or the price exceeds the remaining daily or monthly budget. Try again once that request has finished or check the limits under Balance.',
  ],
  mlBuy: ['Für maximal {price} bestellen', 'Order for up to {price}'],
  mlTestBuy: ['Testabruf für maximal {price} bestätigen', 'Confirm test request for up to {price}'],
  mlReuseFree: [
    'Ein passender Messstand ist bereits gespeichert. Das Öffnen kostet 0 €.',
    'A matching snapshot is already saved. You can open it for €0.',
  ],
  mlRefreshCost: [
    'Eine Aktualisierung kostet extra und erfordert deine Bestätigung.',
    'A refresh costs extra and requires your confirmation.',
  ],
  mlRefreshPrice: ['Preis für Aktualisierung prüfen', 'Check refresh price'],
  mlRefresh: ['Einmalige Aktualisierung', 'One-time refresh'],
  mlPending: [
    'Ein passender Auftrag läuft oder wird geprüft. Es entstehen keine weiteren Kosten.',
    'A matching order is in progress or under review. There is no additional charge.',
  ],
  mlCheckReceipt: [
    'Der Beleg konnte nicht geprüft werden. Prüfe diese Auftrags-ID erneut.',
    'We could not verify the receipt. Check this request ID again.',
  ],
  mlNoReceipt: [
    'Für diese ID liegt noch keine Bestätigung vor.',
    'There is no receipt for this ID yet.',
  ],
  mlSameRequest: [
    'Du kannst dieselbe Bestätigung bis zum Ablauf erneut senden. Der Auftrag wird höchstens einmal berechnet.',
    'You can resend the same confirmation until it expires. You will be charged at most once.',
  ],
  mlReplay: [
    'Dieselbe Bestätigung erneut senden · maximal {price}',
    'Resend the same confirmation · up to {price}',
  ],
  mlReturn: ['Zurück zur Auswahl', 'Back to selection'],
  mlCheckStatus: ['Auftragsstatus prüfen', 'Check order status'],
  mlLastOrder: ['Letzter Auftrag', 'Latest order'],
  mlChecking: ['Beleg wird geprüft', 'Checking receipt'],
  mlUnresolved: [
    'Die Daten kamen nicht an und der Beleg fehlt noch. Du kannst dieselben Daten neu kaufen. Ein später Beleg wird dem ursprünglichen Auftrag zugeordnet.',
    'The data never arrived and the receipt is still missing. You can buy the same data again. A late receipt is matched to the original order.',
  ],
  mlResult: ['Ergebnis öffnen', 'Open result'],
  mlReuse: [
    'Gespeicherte Messstände ohne erneuten Abruf öffnen',
    'Open saved snapshots without an external request',
  ],
  mlConsent: [
    'Mit dem Abruf erlaubst du, Domain, Markt und Zeitraum an {host} zu senden.',
    'By fetching data, you agree to send the domain, market and date range to {host}.',
  ],
  mlCoverage: [
    'Wir speichern den neuesten passenden Messstand mit bis zu 2.000 Zeilen für {site}, auch wenn er unvollständig ist.',
    'We save the latest matching snapshot for {site}, up to 2,000 rows, even if the data is incomplete.',
  ],
  mlFetchDomain: ['Domain-Daten für 0 € abrufen und speichern', 'Fetch and save domain data for €0'],
  mlFetchLinks: ['Linkdaten für 0 € abrufen und speichern', 'Fetch and save link data for €0'],
  mlNoMatch: [
    'Kein passender Messstand gefunden. Wähle einen anderen Markt oder Zeitraum.',
    'No matching snapshot found. Try a different market or date range.',
  ],
  mlFetchUnknown: [
    'Das Speichern ließ sich nicht bestätigen. Prüfe vor einem erneuten Abruf die gespeicherten Messstände.',
    'We could not confirm the save. Check your saved snapshots before trying again.',
  ],
  mlRetry: ['Bereitgestellte Daten erneut prüfen', 'Check available data again'],
  mlChoose: ['Messstand auswählen', 'Select a snapshot'],
  mlLibrary: ['Vom Betreiber bereitgestellt', 'Provided by the operator'],
  mlIntro: [
    'Der Betreiber stellt diese Messstände ohne zusätzliche Kosten bereit.',
    'The operator provides these snapshots at no additional cost.',
  ],
  mlNoResults: [
    'Für diese Domain, den gewählten Markt und den Zeitraum liegen keine Messstände vor.',
    'No snapshots are available for this domain, market and period.',
  ],
  mlOld: ['Älterer Stand', 'Older snapshot'],
  mlEmpty: ['Keine Einträge', 'No entries'],
  mlDepth: ['Prüftiefe', 'Depth'],
  mlTotal: ['von {total} insgesamt', 'of {total} in total'],
  mlStored: ['Bereits gespeichert', 'Already saved'],
  mlOpen: ['Gespeicherten Stand öffnen', 'Open saved snapshot'],
  mlSave: ['Messstand übernehmen', 'Save snapshot'],
  mlLocation: [
    'Der Messstand wird für {site} gespeichert. Es startet keine automatische Messung.',
    'The snapshot will be saved for {site}. This does not start automatic monitoring.',
  ],
  mlUnknown: [
    'Die Übernahme ließ sich nicht bestätigen. Prüfe die aktualisierte Auswahl, bevor du es erneut versuchst.',
    'We could not confirm the save. Check the refreshed list before trying again.',
  ],
} as const
