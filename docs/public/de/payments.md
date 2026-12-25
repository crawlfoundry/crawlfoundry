# Guthaben aufladen

Organisationen können Guthaben selbst kaufen, sobald der Betreiber einen Zahlungsanbieter eingeschaltet hat. Ohne Anbieter ändert sich nichts: Es gibt dann keinen Knopf zum Aufladen und keinen Kontakt zu Polar oder Stripe.

## Guthaben kaufen

1. Öffne **Team und Guthaben** → **Guthaben** und wähle **Guthaben aufladen**. Das dürfen Inhaber, Admins und Mitglieder mit Zugriff auf die Abrechnung.
2. Wähle 10, 20, 50, 100 oder 200 € netto und bestätige, dass du für ein Unternehmen kaufst. Privatkunden können zum Start noch kein Guthaben kaufen.
3. Bezahle auf der Seite des Anbieters. Bei Polar siehst du dort auch die Steuer deines Landes.
4. Du kommst zurück und siehst, ob das Geld angekommen ist. Bricht die Verbindung ab, geht nichts verloren. Die Zahlung wird spätestens am nächsten Tag gebucht. Bezahle deshalb nicht noch einmal.

Jede Zahlung steht unter **Aufladungen**. Verkauft Polar, liegt dort auch die Rechnung von Polar.

## Rechnungsangaben und Rechnungen

Verkauft der Betreiber das Guthaben, fragt die erste Aufladung im selben Fenster nach den Rechnungsangaben deiner Firma: Firmenname, Anschrift und Land, auf Wunsch auch USt-IdNr., eine E-Mail-Adresse für Rechnungen und eine Bestellnummer oder Kostenstelle. Fehlt etwas oder ist dein Land nicht möglich, nennt das Fenster den Grund. Der Gesamtpreis mit Steuer erscheint, sobald die Angaben vollständig sind.

Der Reiter **Rechnungen** unter **Team und Guthaben** listet alle Rechnungen. Er erscheint, sobald diese Installation selbst Guthaben verkauft oder du eine Rechnung bekommen hast. Wähle eine Rechnung, um sie zu sehen, groß anzusehen oder als PDF herunterzuladen. Das PDF enthält die Rechnung auch als Daten (ZUGFeRD), damit Buchhaltungsprogramme sie lesen können.

- Nach der Zahlung kommt die Rechnung als Anhang per E-Mail, an die Adresse aus den Rechnungsangaben oder sonst an die Person, die gekauft hat. Du kannst sie noch einmal senden.
- Die Angaben änderst du im Reiter. Ist Name oder Anschrift auf einer Rechnung falsch, lässt du sie dabei neu ausstellen. Die Beträge bleiben gleich. Würde sich die Steuer ändern, brauchst du eine Erstattung und einen neuen Kauf.
- Eine Erstattung oder Rückbuchung ergibt eine Korrektur, die die ursprüngliche Rechnung nennt.

## Erstattung

Für unbenutztes gekauftes Guthaben fragst du in der Liste eine Erstattung an. Der Betrag ist gesperrt, bis der Betreiber entscheidet. Nach der Freigabe geht das Geld auf dem Weg zurück, auf dem du bezahlt hast.

Ficht jemand eine Zahlung bei der Bank an, kann die Organisation nichts ausgeben, bis die Bank entschieden hat.

## Für Betreiber

Unter **Admin** → **Zahlungen** richtest du Polar und Stripe ein, jeweils getrennt für Test und Echtbetrieb. Die Schlüssel werden verschlüsselt gespeichert und nie wieder angezeigt.

|                        | Polar                                | Stripe                                    |
| ---------------------- | ------------------------------------ | ----------------------------------------- |
| Verkäufer              | Polar                                | du                                        |
| Steuer                 | legt Polar fest                      | aus deinen Angaben als Verkäufer          |
| Rechnung an den Kunden | schreibt Polar                       | schreibt diese Installation               |
| Nötig zum Einschalten  | Schlüssel und Kennung eines Produkts | Schlüssel und deine Angaben als Verkäufer |

### Polar

Lege bei Polar ein einmaliges Produkt an. Sein Preis ist egal, die App setzt ihn je Kauf. Der Schlüssel gehört zur Organisation und braucht diese Rechte: `organizations:read`, `products:read`, `checkouts:read`, `checkouts:write`, `orders:read`, `refunds:read`, `refunds:write` und `disputes:read`.

Mit dem Quellcode zur Hand übernimmst du vorhandene Zugangsdaten von Polar auch per Pipe. Sie erscheinen dann weder auf dem Bildschirm noch im Befehlsverlauf. Die Eingabe enthält `POLAR_ACCESS_TOKEN` und, falls vorhanden, `POLAR_WEBHOOK_SECRET` als Zeilen der Form `KEY=VALUE`:

```sh
corepack pnpm payments:import < polar.env
```

Ohne `--production` schreibt der Befehl in die lokale Entwicklungsdatenbank. Für eine Installation braucht er `--production` und dazu `CF_DB_HOST`, `CF_EPOCH` und `CF_SECRET_DIR`. Mit `--sandbox` übernimmst du einen Schlüssel für Test, mit `--replace` ersetzt du gespeicherte Zugangsdaten. Der Befehl liest bei Polar nur, speichert die Zugangsdaten verschlüsselt und lässt den Anbieter ausgeschaltet. Fehlende Rechte nennt er. Schalte Polar danach unter **Zahlungen** ein und lösche die Datei.

### Stripe

Nimm einen geheimen Schlüssel. Ein Schlüssel für Test passt nur zu Test. Ein eingeschränkter Schlüssel muss Checkout-Sitzungen und Erstattungen schreiben und Zahlungen, Belastungen, Streitfälle, Salden und das eigene Konto lesen dürfen.

### Verkäuferangaben

Für eigene Verkäufe über Stripe oder Überweisung trägst du unter **Zahlungen** → **Verkäufer** ein, wer verkauft: Name mit Rechtsform, Anschrift, E-Mail für Rückfragen, Steuernummer oder USt-IdNr., Besteuerung, Steuersatz und das Kürzel vor der Rechnungsnummer. Bei der Besteuerung ist nichts vorausgewählt. Kläre sie mit deinem Steuerberater. Ohne diese Angaben lassen sich weder Stripe noch eine Überweisung nutzen, auch nicht für einen Test, und das Fenster sagt es dir.

- Jede Änderung ist eine neue Fassung. Schon geschriebene Rechnungen behalten die Angaben, mit denen sie entstanden sind.
- Nimmst du **Eigenen Verkauf erlauben** zurück, wird Stripe ausgeschaltet. Erlaubst du ihn wieder, bleibt Stripe aus, bis du es selbst einschaltest.
- Ohne USt-IdNr. oder als Kleinunternehmer verkaufst du nur an Firmen in Deutschland. Firmen in anderen EU-Ländern brauchen eine bestätigte USt-IdNr. Außerhalb der EU verkauft nur Polar.
- Richte den Mailserver ein, damit Kunden ihre Rechnungen per E-Mail bekommen. Ohne ihn finden sie sie nur in der App.
- Rechnungen bleiben bis zum Ende des achten Jahres nach der Ausstellung und werden dann gelöscht. Läuft eine Betriebsprüfung, hältst du das Löschen im selben Fenster an.

### Meldungen des Anbieters

Eine Meldeadresse ist nicht nötig. Zahlungen werden auch gebucht, wenn der Kunde zurückkommt, und einmal am Tag beim Anbieter abgeglichen. Ist die Installation unter einer öffentlichen https-Adresse erreichbar, zeigt das Fenster nach dem Speichern eine Adresse für Meldungen. Damit werden Zahlungen auch dann sofort gebucht, wenn der Kunde das Fenster schließt.

| Anbieter | Ereignisse                                                                                                                                                                                 |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Polar    | `checkout.updated`, `checkout.expired`, `order.paid`, `order.updated`, `order.refunded`, `refund.created`, `refund.updated`, `dispute.created`, `dispute.updated`                          |
| Stripe   | `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, alle `refund.*` und alle `charge.dispute.*` |

### Test und Echtbetrieb

Ein Testkauf durchläuft alles, gibt aber kein nutzbares Guthaben. Der Echtbetrieb lässt sich erst einschalten, wenn du eingetragen hast, wer die steuerliche Behandlung des Guthabens geklärt hat und wann. Nimmst du den Eintrag zurück, beginnen keine neuen Käufe mehr. Bereits begonnene Zahlungen werden weiter gebucht.

### Überweisungen und Prüffälle

- Eine geprüfte Überweisung buchst du mit **Überweisung buchen**. Dafür brauchst du deine Verkäuferangaben und die Rechnungsangaben der Organisation. Dieselbe Bankreferenz bucht nie zweimal. Du musst dafür kein Mitglied der Organisation sein.
- Über Erstattungen entscheidest du unter **Zahlungen**. Jede Entscheidung steht mit Person, Zeitpunkt und Begründung in der Aktivität der Organisation.
- Nimmt der Anbieter eine freigegebene Erstattung etwa eine Stunde lang nicht an, erscheint sie wieder zur Entscheidung. Der Betrag bleibt gesperrt. Lehnt Stripe eindeutig ab, erscheint sie sofort wieder. Eine erneute Freigabe sucht zuerst nach einer schon vorhandenen Erstattung. Bei eigenen Verkäufen über Stripe kannst du den Betrag auch selbst überweisen und mit der Bankreferenz buchen.
- Antwortet Stripe nicht eindeutig, etwa nach einem Abbruch oder Serverfehler, kann die Erstattung schon unterwegs sein. Die Entscheidung ist dann gesperrt, und das Fenster nennt den Grund und den Zeitpunkt, ab dem du auch ohne Antwort entscheiden kannst. Die Anfrage läuft bis zu 23 Stunden mit demselben Schlüssel weiter. Danach liest die App nur noch und bucht eine gefundene Erstattung von allein. Findet sie zweimal keine, frühestens 24 Stunden nach dem letzten Auftrag und mit einer Stunde Abstand, bist du wieder dran. Vor einer neuen Freigabe oder einer eigenen Überweisung öffnest du die Zahlung bei Stripe und bestätigst, dass dort keine Erstattung steht. Person und Zeitpunkt werden festgehalten.
- Schickt die Bank eine Erstattung später zurück, steht der Betrag dem Kunden wieder als Guthaben zur Verfügung.
- Solange ein Streitfall offen ist, kann die Organisation nichts ausgeben.
- Passen Betrag und Bestellung nicht zusammen, wird nichts gebucht und ein Prüffall erscheint.
- Wechselst du das Konto beim Anbieter, bleibt das alte lesbar, bis seine offenen Käufe erledigt sind.
