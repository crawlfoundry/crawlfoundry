# Kundenberichte

English: [docs/reports.md](../reports.md)

Ein Kundenbericht ist ein eingefrorenes Dokument (`kind: 'report'`). Die Web-App setzt es
aus gespeicherten Messungen einer Website zusammen. Nichts wird neu abgerufen, nichts
kostet Geld, und ein Kapitel ohne gespeicherte Messung entfällt.

## Seite

- **Datenstand**: acht Quellen als 4 × 2 Kacheln (schmal 2 × 4) mit Zustand (aktuell bis
  30 Tage, älter, offen), Datum der letzten gespeicherten Messung und einer Aktion
  (Einrichten oder Messen), nur wenn die Quelle nicht aktuell ist. Tafel und
  Erstellen-Dialog lesen den Stand aus einer Funktion (`sourceStatus` in
  `reports-board.tsx`): das neuere Datum aus gespeicherter Messung und neuestem Kapitel.
- **Berichtsliste**: Stand (Entwurf, gesendet, im Versand, nicht zugestellt, nur Link),
  geöffnet (erster Aufruf eines öffentlichen Links), Empfänger, 25 Zeilen je Seite.
- Ohne Berichte zeigt die Seite **So sieht der erste Bericht aus** mit echter Vorschau.

## Erstellen

Thema (SEO-Entwicklung oder Agentenarbeit), Umfang (**Veränderungen** oder
**Vollständig**), Zeitraum (Segmente 7 T · 1 M · 3 M · 6 M · 12 M · 16 M), Design
(**Brief**, **Bilanz**, **Karten**), Quellen an/aus und Reihenfolge, Notiz und Versand:
**Per E-Mail senden** an bis zu fünf Empfänger oder **Nur Link**. Eine Quelle ohne Kapitel
nennt neben **Messen** den Preis oder **kostenlos** (Rankings: kostenlose Preisvorschau
aller beobachteten Suchbegriffe, andere bezahlte Werkzeuge: Preis im Werkzeug). Ab 1280 px
ist die Vorschau breit (E2), darunter kompakt (E1). Der Dialog passt in das Fenster, nur
die Quellenliste und die Vorschau scrollen.

Der Berichtszeitraum ist genau `periodWindow`: die gewählten Tage bis gestern (UTC),
verglichen mit dem gleich langen Zeitraum davor. Eine Quelle, deren Tage früher enden
(Search Console), behält den Zeitraum und nennt ihren letzten Tag als **Daten bis …**.

Nach dem Erstellen fragt **Regelmäßig senden** zuerst die Empfänger der Ausgaben ab und
öffnet dann den gemeinsamen Zeitplan-Dialog mit Start- und Enddatum. Später öffnet **Versand an
Kunden** im Bericht oder ein Klick auf die Empfänger in der Liste denselben Ablauf: Empfänger und
Notiz ändern, dann den bestehenden Zeitplan samt Enddatum. Die Platzverteilung zeigt Legende,
Werte und Achse, Verläufe eine Werteskala, damit Druck und Link ohne Überfahren lesbar sind.

## Kapitel

`ReportChapter` in `packages/contracts/src/documents.ts` nennt 17 Kapitel. Ein Kapitel
enthält formatierte Kennzahlen, optional eine Tabelle (bis 6 Spalten und 25 Zeilen), ein
optionales Diagramm (Fläche, Balken oder Stapel, bis 24 Punkte) und einen nächsten
Schritt. **Veränderungen** behält nur Kapitel über Veränderungen, drei Zeilen und keine
Tabellen. **Vollständig** zeigt bis zu zehn Zeilen. Veränderungsspalten speichern einen
Wert mit Vorzeichen, Plus ist besser (Positionen: gewonnene Plätze), und erscheinen als
Delta-Chip des Produkts.

Ranking-Kapitel lesen das gespeicherte Ranking-Lesemodell: neue und verlorene Suchbegriffe
in den Top 100 (seit Beginn des Zeitraums), eigene Seiten für denselben Suchbegriff
(Kannibalisierung), besondere Suchergebnisse (SERP-Übersicht) und sechs Monate
Platzverteilung (Zeitverlauf, Stapeldiagramm mit den Produkttönen). **Lokale Sichtbarkeit**
erscheint nur, wenn Local Tracking im Zeitraum eine Gebietsmessung gespeichert hat, sonst
entfällt das Kapitel.

## Öffentlicher Link und Versand

- Link: `/r/<id>#<geheimnis>`, der Server speichert nur den SHA-256-Wert. Ablauf, Widerruf
  und Aufrufzähler (erster und letzter Aufruf) liegen in `app.public_report_link`.
  Unbekannte, fremde und widerrufene Links antworten gleich.
- E-Mail: `POST /api/v1/workspaces/:id/report-delivery/send/:report` legt einen Link an und
  reiht je Empfänger eine Mail in den Mail-Ausgang ein, alles in einer Transaktion. Ohne
  Mailserver wird nichts gespeichert (`unavailable`). `app.report_delivery` und
  `app.report_delivery_recipient` halten fest, wer welchen Link bekam, die Liste liest den
  Mailstand aus dem Ausgang.
- Absendername und Antwortadresse des Brandings stehen in jeder Berichtsmail
  (`app.mail_outbox.sender_name`, `reply_to`, Migration `report_plan.sql`).
- Geplante Ausgaben: `app.report_plan` hält je Bericht bis zu fünf Empfänger, eine Notiz und
  die Adresse der Installation. Der Worker baut jede Ausgabe mit Thema, Umfang und aktuellem
  Branding der Vorlage und legt in derselben Transaktion einen Link (90 Tage) und je
  Empfänger eine Mail über denselben Ausgang an. Ein Teil ohne Daten sagt **Messung fehlt
  zum Termin**. Ohne Mailserver bleibt die Ausgabe ungesendet. Mitglieder ohne
  Verwaltungsrecht lesen einen leeren Versandstand und Plan.
- `app.report_projection` friert Kapitel, Tabelle, Diagramm, nächsten Schritt und Branding
  in die öffentliche Kopie ein und entfernt interne Quellen.

## Branding

Ein Standard je Organisation (Inhaber oder Admin) und optional ein vollständiger Ersatz je
Website (Mitglieder, die die Website verwalten). Agenturname, Kürzel, Kontakt, Fußzeile,
Haupt- und Akzentfarbe, Schrift, zwei Logos (PNG, JPEG oder WebP als Data-URL),
Absendername und Antwortadresse. Die Hauptfarbe braucht auf Weiß einen Kontrast von 4,5,
das prüft der Vertrag auf dem Server. Ein für Text zu heller Akzent färbt nur Flächen.
Das Branding wird beim Erstellen in den Bericht eingefroren.

## Druck

Die Berichtsseite druckt auf A4: Das Deckblatt steht auf eigener Seite, Kapitel, Tabellen
und Diagramme brechen nicht um. Ein serverseitiges PDF gibt es nicht: Der lokale Renderer
ist nicht für Druckdokumente gebaut, „Als PDF drucken“ im Browser bleibt der Weg zur Datei.
