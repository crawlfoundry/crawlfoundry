# Website transfer

## English

Both owners must use the same installation. Assigning a site to a different customer in the same organization is a separate action.

1. The receiving owner opens **Organization → Settings → Receive website** and creates a single-use code. Share it privately with the sending owner. It is shown once and expires in 24 hours.
2. The sending owner opens **Website → Settings → Access → Transfer website**, enters the code, checks the destination and approves each data category. Expand either organization name to verify its ID.
3. While the offer is open, the site is read-only. Either owner can cancel. The recipient reviews the same data categories before accepting. A change to the inventory, owner or authorization requires a fresh review.

The site keeps its ID, market, language and page limit. Acceptance clears the customer assignment and display name, withdraws prior access to this site and starts the recipient in HTML export mode. Other sites and memberships stay in place. The system blocks transfers with unresolved work, connected services, paid orders, private documents, schedules or other incompatible history. Resolve the listed reasons before retrying.

Only explicitly approved keywords, manual or file-based measurements and eligible static audit results can accompany the site. All audits must be completed HTML exports by the sending owner for the current customer, with the original permissions and detail data still available. Job records, source HTML files, credentials and billing stay outside the received archive.

**Access and reports.** Only signed-in team members with current website access can read received audits and work packages created from them. The database checks the receiving organization, customer and access revision on every read. A new customer assignment permanently ends that permission, including after a later reversal. API and MCP keys cannot read these records. The package keeps an internal reference to its transfer receipt after evidence expiry. Expiry removes the snapshot.

Customer report templates omit received audits and work based on those audits. The server releases a reviewed revision bound to its organization, site, customer, access revision and installation. The public projection contains approved text and aggregate values. It cannot retrieve an audit by ID. Editors can still enter arbitrary text. Review the content before sharing. Access withdrawal cannot recall text copied by a user or a CSV already saved locally.

## Deutsch

Beide Inhaber müssen dieselbe Installation nutzen. Die Zuordnung zu einem anderen Kunden innerhalb der eigenen Organisation ist ein eigener Vorgang.

1. In der Zielorganisation unter **Organisation → Einstellungen → Website übernehmen** einen Empfangscode erstellen. Den einmal sichtbaren Code vertraulich an die bisherige Inhaberin oder den bisherigen Inhaber senden. Er gilt 24 Stunden für eine Übergabe.
2. In der bisherigen Organisation unter **Website → Einstellungen → Zugriff → Website übergeben** den Code eingeben, das Ziel prüfen und jede Datenart einzeln freigeben. Ein Klick auf den Organisationsnamen zeigt die ID.
3. Solange das Angebot offen ist, bleibt die Website schreibgeschützt. Beide Seiten können abbrechen. Die empfangende Seite prüft und bestätigt denselben Umfang. Ändern sich Inhalt, Inhaberschaft oder Berechtigung, ist eine neue Prüfung nötig.

Website-ID, Markt, Sprache und Seitenlimit bleiben erhalten. Mit der Annahme entfallen Kundenzuordnung, Anzeigename und frühere Zugriffe auf diese Website. Die Zielorganisation startet mit HTML-Exporten. Andere Websites und Mitgliedschaften bleiben unberührt. Offene Vorgänge, verbundene Dienste, bezahlte Bestellungen, private Dokumente, Zeitpläne und weitere unvereinbare Daten blockieren die Übergabe. Die Vorschau nennt die jeweiligen Gründe.

Übertragbar sind ausdrücklich bestätigte Keywords, manuell erfasste oder aus Dateien eingelesene Messungen und geeignete statische Prüfungen. Alle Prüfungen müssen abgeschlossene HTML-Exporte der übergebenden Person für die aktuelle Kundenzuordnung sein. Die ursprüngliche Berechtigung und die Details müssen noch vorliegen. Aufträge, HTML-Dateien, Schlüssel und Abrechnungen gehören nicht zum freigegebenen Archiv.

**Zugriff und Berichte.** Nur das angemeldete Team mit Zugriff auf die Website kann übernommene Prüfungen und daraus erstellte Arbeitspakete lesen. Bei jedem Abruf prüft die Datenbank Zielorganisation, Kundenzuordnung und Berechtigungsversion. Ein Kundenwechsel beendet die Freigabe dauerhaft, auch bei späterer Rückkehr. API- und MCP-Schlüssel erhalten keinen Zugriff. Am Arbeitspaket bleibt ein interner Verweis auf die Freigabe erhalten, wenn der Messbeleg bei Fristablauf gelöscht wird.

Kundenberichte lassen übernommene Prüfungen und die daraus abgeleiteten Aufgaben beim Zusammenstellen aus. Der Server bindet eine freigegebene Berichtsversion an Organisation, Website, Kunden, Berechtigungsversion und Installation. Die Kundenansicht enthält freigegebene Texte und zusammengefasste Werte. Sie kann keine Prüfung anhand ihrer ID abrufen. Frei eingegebene Texte müssen vor der Freigabe redaktionell geprüft werden. Bereits kopierte Texte und lokal gespeicherte CSV-Dateien lassen sich durch einen Rechteentzug nicht zurückholen.
