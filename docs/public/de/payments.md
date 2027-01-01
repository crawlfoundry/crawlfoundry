# Guthaben aufladen

**Für den Testbetrieb** ist kein Zahlungskonto nötig. Lass echte Zahlungen in der Docker-Vorabversion ausgeschaltet. Seit 0.0.3 sendet Crawl Foundry pro Freigabe höchstens einen Erstattungsauftrag. Waren in 0.0.2 Zahlungen aktiv, gleiche jede offene Erstattung mit Polar ab. Blieb die Antwort aus, konnte 0.0.2 dieselbe Teilerstattung ohne erneute Freigabe doppelt auslösen.

Organisationen können Guthaben selbst kaufen, sobald der Betreiber einen Zahlungsanbieter eingeschaltet hat. Ohne Anbieter ändert sich nichts: Es gibt dann keinen Knopf zum Aufladen und keinen Kontakt zu Polar oder Stripe.

## Wie viel kann ich heute nutzen?

Unter **Team und Guthaben → Guthaben** siehst du für jede Guthabenart den Restbetrag und den heute verfügbaren Anteil. Wenn du 5 € gekauft hast und noch 5 € Startguthaben hast, sind das insgesamt 10 €. Ohne Verbrauch oder Vormerkungen kannst du heute 7 € nutzen. Davon sind 5 € gekauft und 2 € stammen aus dem Startguthaben.

Für den zweiten Bonus von 5 € brauchst du bis zum angezeigten Termin **eine einzelne Aufladung ab 10 € netto**. Zwei Zahlungen über je 5 € zählen nicht zusammen. Beim Aufladen siehst du vor der Zahlung, um wie viel du den gewählten Betrag noch erhöhen musst.

## Guthaben kaufen

1. Öffne **Team und Guthaben** → **Guthaben** und wähle **Guthaben aufladen**. Das dürfen Inhaber, Admins und Mitglieder mit Zugriff auf die Abrechnung.
2. Verkauft Polar das Guthaben, kannst du privat oder für ein Unternehmen kaufen. Wähle 5, 10, 20, 50, 100 oder 200 € oder gib einen ganzen Eurobetrag von 5 bis 200 ein. Für einen privaten Kauf brauchst du keine Firma. Bei anderen Zahlungswegen stehen Unternehmen 10, 20, 50, 100 und 200 € zur Auswahl.
3. Der gewählte Betrag ist dein Nettoguthaben. Polar zeigt vor der einmaligen Zahlung die Steuer und den Gesamtpreis an. Bei 19 % Steuer kosten beispielsweise 5 € Guthaben insgesamt 5,95 €. Bezahle auf der Seite des Anbieters.
4. Nach der Rückkehr zeigt ein Fenster, ob dein Guthaben eingegangen ist. Von dort gehst du zurück zur vorherigen Seite, lädst weiter auf oder öffnest die Rechnung. Die App prüft offene Zahlungen täglich. Bleibt die Gutschrift aus, bezahle nicht erneut und frag beim Betreiber nach.

Hast du beim Auswählen von Daten aufgeladen, kehre zum ursprünglichen Fenster zurück. Sobald die Zahlung erscheint, wähle **Fertig**. Du siehst das neue Guthaben und behältst deine Auswahl. Scheitert die Preisprüfung, kannst du sie kostenlos wiederholen. Dabei kaufst du nichts.

Nur du kannst die Bestätigung einer Aufladung abrufen, die du selbst begonnen hast. Der bezahlte Betrag enthält die Steuer. Gutschrift und Bonus sind getrennt ausgewiesen. Bei neuen Aufladungen beziehen sich das gesamte und das sofort verfügbare Guthaben auf den Zeitpunkt der Gutschrift. Die Tagesgrenze des Startguthabens, vorgemerkte Beträge und offene Schulden können beeinflussen, wie viel du ausgeben kannst. Ein späterer Bonus, eine Erstattung oder eine Rückbuchung ändert diese früheren Stände nicht. Bei älteren Aufladungen können beide Stände fehlen.

Die Rückkehr von der Bezahlseite und die Wartezeit sagen nichts darüber aus, ob Geld abgebucht wurde. Ist die Zahlung unklar, frag vor einem neuen Versuch beim Anbieter nach. Die Rückkehr zur Ausgangsseite löst keinen Kauf aus. Bei Connect kannst du nur über eine gültige Verbindung zurückkehren.

Jede Zahlung steht unter **Aufladungen**. Verkauft Polar, liegt dort auch die Rechnung von Polar.

## Rechnungsangaben und Rechnungen

Verkauft der Betreiber das Guthaben, fragt die erste Aufladung im selben Fenster nach den Rechnungsangaben deiner Firma: Firmenname, Anschrift und Land, auf Wunsch auch USt-IdNr., eine E-Mail-Adresse für Rechnungen und eine Bestellnummer oder Kostenstelle. Fehlt etwas oder ist dein Land nicht möglich, nennt das Fenster den Grund. Der Gesamtpreis mit Steuer erscheint, sobald die Angaben vollständig sind.

Der Reiter **Rechnungen** unter **Team und Guthaben** listet alle Rechnungen. Er erscheint, sobald diese Installation selbst Guthaben verkauft oder du eine Rechnung bekommen hast. Wähle eine Rechnung, um sie zu sehen, groß anzusehen oder als PDF herunterzuladen. Das PDF enthält die Rechnung auch als Daten (ZUGFeRD), damit Buchhaltungsprogramme sie lesen können.

- Nach der Zahlung kommt die Rechnung als Anhang per E-Mail, an die Adresse aus den Rechnungsangaben oder sonst an die Person, die gekauft hat. Du kannst sie noch einmal senden.
- Die Angaben änderst du im Reiter. Ist Name oder Anschrift auf einer Rechnung falsch, lässt du sie dabei neu ausstellen. Die Beträge bleiben gleich. Würde sich die Steuer ändern, brauchst du eine Erstattung und einen neuen Kauf.
- Eine Erstattung oder Rückbuchung ergibt eine Korrektur, die die ursprüngliche Rechnung nennt.

## Erstattung

Für unbenutztes gekauftes Guthaben fragst du in der Liste eine Erstattung an. Der Betrag ist gesperrt, bis der Betreiber entscheidet. Nach der Freigabe geht das Geld auf dem Weg zurück, auf dem du bezahlt hast.

Scheitert eine schon gebuchte Erstattung, wird der Betrag wieder gutgeschrieben. Erreicht dieselbe Aufladung dadurch wieder 10 € netto, bekommst du auch den ungenutzten Bonus zurück. Sein Ablaufdatum bleibt gleich.

Ficht jemand eine Zahlung bei der Bank an, kann die Organisation nichts ausgeben, bis die Bank entschieden hat.

## Für Betreiber

Unter **Admin** → **Zahlungen** richtest du Polar und Stripe ein, jeweils getrennt für Test und Echtbetrieb. Die Schlüssel werden verschlüsselt gespeichert und nie wieder angezeigt.

|                        | Polar                       | Stripe                                    |
| ---------------------- | --------------------------- | ----------------------------------------- |
| Verkäufer              | Polar                       | du                                        |
| Steuer                 | legt Polar fest             | aus deinen Angaben als Verkäufer          |
| Rechnung an den Kunden | schreibt Polar              | schreibt diese Installation               |
| Nötig zum Einschalten  | Schlüssel und Einmalprodukt | Schlüssel und deine Angaben als Verkäufer |

Scheitert die Einrichtung der Meldungen, bleibt das Produkt gespeichert. Fehlen nur Rechte für Meldungen, kannst du über ein aktives Konto weiter verkaufen. Ergänze das fehlende Recht und wiederhole die Einrichtung.

**Einrichten** öffnet ein Fenster, das dich auf kleinen Seiten mit höchstens drei Anweisungen und einem Bild der Stelle beim Anbieter führt.

1. Bei Stripe trägst du zuerst ein, wer verkauft. Danach öffnest du die Seite für den Schlüssel, setzt die genannten Rechte und fügst ihn ein. Crawl Foundry prüft ihn sofort und nennt fehlende Rechte am Feld.
2. **Jetzt anlegen** richtet den Rest in deinem Konto ein: bei Polar das Produkt und bei einer öffentlichen HTTPS-Adresse die Zahlungsmeldungen. Scheitert ein Teil, bleibt der andere gespeichert. Ergänze das fehlende Recht oder warte, bis der Anbieter wieder antwortet. Beim nächsten Versuch prüft Crawl Foundry zuerst, was schon vorhanden ist.
3. Im Echtbetrieb trägst du ein, wer die Steuer geklärt hat. **Einschalten** gibt Aufladungen frei.

Du kannst jederzeit aufhören, das Fenster öffnet beim nächsten Mal beim ersten offenen Schritt. **Ansehen** zeigt später, was gilt und wann es geprüft wurde. Dort änderst du jeden Schritt für sich, prüfst noch einmal, schaltest aus oder entfernst den Zugang.

Die kostenlose Prüfung liest nur Daten und nennt dir fehlende Leserechte. Ob du auch schreiben darfst, zeigt sich erst bei der Nutzung. Lehnt der Anbieter einen Kauf wegen des Schlüssels oder fehlender Rechte ab, steht beim Konto **Prüfung fehlgeschlagen**. Prüfe dann die Schreibrechte und ob dein Konto beim Anbieter Zahlungen annehmen darf. Beim Einschalten prüft die App den Zugang erneut, bei Stripe auch deine Verkäuferangaben und im Echtbetrieb die steuerliche Freigabe. Ein eingeschaltetes Konto bleibt beim Wechsel des Schlüssels an. Scheitert er, gilt der bisherige Schlüssel weiter. Der Schlüssel einer anderen Organisation oder eines anderen Kontos wird abgelehnt. Willst du wirklich wechseln, entferne vorher den Zugang.

Richtest du nach dem Entfernen dieselbe Organisation oder dasselbe Konto wieder ein, bleiben Verlauf, offene Käufe, Erstattungen und Streitfälle erhalten. Schalte das Konto zum Schluss wieder ein. Der Schritt für den Schlüssel kann erledigt sein, obwohl das Schreibrecht noch offen ist. Der Hinweis verschwindet, sobald du mit diesem Schlüssel einen Kauf gestartet oder eine Erstattung ausgelöst hast.

### Polar

Erstelle einen Schlüssel für deine Organisation bei [Polar](https://polar.sh/dashboard) oder in der [Testumgebung](https://sandbox.polar.sh/dashboard). Für die vollständige automatische Einrichtung brauchst du elf Rechte.

- Zum Prüfen und Verkaufen gelten die bisherigen acht Rechte `organizations:read`, `products:read`, `checkouts:read`, `checkouts:write`, `orders:read`, `refunds:read`, `refunds:write` und `disputes:read`.
- Ergänze `products:write` zum Anlegen des Produkts sowie `webhooks:read` und `webhooks:write` für die Meldungen. Ohne öffentliche HTTPS-Adresse entfallen die letzten beiden.

Fehlt dein Produkt oder wurde es archiviert oder gelöscht, sucht Crawl Foundry das für dieses Konto markierte Einmalprodukt. Bei Bedarf legt die App **Guthaben** (auf Englisch **Credit**) mit einem Listenpreis von 10 € an. Nutzt deine Organisation bei Polar eine andere Standardwährung, ergänzt die App dafür einen zweiten Festpreis. Bei jedem Kauf über Crawl Foundry übermittelt sie nur den gewählten Betrag in Euro.

**Mit einem eigenen Produkt** genügen die bisherigen acht Rechte. Sende seine Kennung als `product` an `POST /api/v1/operator/payments/account`, das Fenster fragt nicht danach.

Mit dem Quellcode zur Hand übernimmst du vorhandene Zugangsdaten von Polar auch per Pipe. Sie erscheinen dann weder auf dem Bildschirm noch im Befehlsverlauf. Die Eingabe enthält `POLAR_ACCESS_TOKEN` und, falls vorhanden, `POLAR_WEBHOOK_SECRET` als Zeilen der Form `KEY=VALUE`:

```sh
corepack pnpm payments:import < polar.env
```

Ohne `--production` schreibt der Befehl in die lokale Entwicklungsdatenbank. Für eine Installation braucht er `--production` und dazu `CF_DB_HOST`, `CF_EPOCH` und `CF_SECRET_DIR`. Mit `--sandbox` übernimmst du einen Schlüssel für Test, mit `--replace` ersetzt du gespeicherte Zugangsdaten. Der Befehl liest bei Polar nur, speichert die Zugangsdaten verschlüsselt und lässt ein neues Konto ausgeschaltet. Ein eingeschaltetes Konto bleibt beim Schlüsselwechsel an. Fehlende Rechte nennt er. Schalte Polar danach unter **Zahlungen** ein und lösche die Datei.

### Stripe

Nimm einen [geheimen Schlüssel von Stripe](https://dashboard.stripe.com/apikeys). Ein Schlüssel für Test passt nur zu Test. Ein eingeschränkter Schlüssel muss Checkout-Sitzungen und Erstattungen schreiben und Zahlungen, Belastungen, Streitfälle, Salden und das eigene Konto lesen dürfen. Für automatische Meldungen erlaube außerdem das Schreiben von Meldezielen (`webhook_endpoints:write`). Das schließt das Lesen ein. Ohne öffentliche HTTPS-Adresse oder mit einem eigenen Ziel entfällt dieses Recht. Für Stripe brauchst du kein eigenes Produkt.

### Verkäuferangaben

Für eigene Verkäufe über Stripe oder Überweisung trägst du unter **Zahlungen** → **Verkäufer** ein, wer verkauft: Name mit Rechtsform, Anschrift, E-Mail für Rückfragen, Steuernummer oder USt-IdNr., Besteuerung, Steuersatz und das Kürzel vor der Rechnungsnummer. Bei der Besteuerung ist nichts vorausgewählt. Kläre sie mit deinem Steuerberater. Ohne diese Angaben lassen sich weder Stripe noch eine Überweisung nutzen, auch nicht für einen Test, und das Fenster sagt es dir.

- Jede Änderung ist eine neue Fassung. Schon geschriebene Rechnungen behalten die Angaben, mit denen sie entstanden sind.
- Nimmst du **Eigenen Verkauf erlauben** zurück, wird Stripe ausgeschaltet. Erlaubst du ihn wieder, bleibt Stripe aus, bis du es selbst einschaltest.
- Ohne USt-IdNr. oder als Kleinunternehmer verkaufst du nur an Firmen in Deutschland. Firmen in anderen EU-Ländern brauchen eine bestätigte USt-IdNr. Außerhalb der EU verkauft nur Polar.
- Richte den Mailserver ein, damit Kunden ihre Rechnungen per E-Mail bekommen. Ohne ihn finden sie sie nur in der App.
- Rechnungen bleiben bis zum Ende des achten Jahres nach der Ausstellung und werden dann gelöscht. Läuft eine Betriebsprüfung, hältst du das Löschen im selben Fenster an.

### Meldungen des Anbieters

Mit Meldungen kann die App Zahlungen auch dann buchen, wenn der Kunde das Fenster schließt. Ohne öffentliche HTTPS-Adresse entfällt dieser Schritt. Die App bucht auch bei der Rückkehr des Kunden und gleicht Zahlungen täglich ab.

Ein gespeichertes Geheimnis bleibt erhalten. Fehlt es, speichert die App das neue Geheimnis verschlüsselt. Bei Polar ergänzt sie fehlende Ereignisse an derselben Adresse. Stripe zeigt das Geheimnis nur einmal. Fehlt es, ersetzt die App nur das für dieses Konto markierte Ziel mit genau derselben Adresse. Ein selbst angelegtes Ziel bleibt bestehen. Speichere dessen Geheimnis vor der Einrichtung, wenn du ein zweites Ziel vermeiden willst.

**Ein eigenes Ziel** legst du beim Anbieter mit den folgenden Ereignissen an. Seine Adresse ist `hookPrefix`, gefolgt vom `hook` des Kontos, beides aus `GET /api/v1/operator/payments`. Sein Geheimnis sendest du als `hookSecret` an `POST /api/v1/operator/payments/account`. Bei einem neuen Geheimnis entfällt der alte Nachweis. Nach einer Wiederherstellung fügst du den Schlüssel erneut ein und wiederholst die Einrichtung.

| Anbieter | Ereignisse                                                                                                                                                                                 |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Polar    | `checkout.updated`, `checkout.expired`, `order.paid`, `order.updated`, `order.refunded`, `refund.created`, `refund.updated`, `dispute.created`, `dispute.updated`                          |
| Stripe   | `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, alle `refund.*` und alle `charge.dispute.*` |

### Test und Echtbetrieb

Ein Testkauf durchläuft alles, gibt aber kein nutzbares Guthaben. Der Echtbetrieb lässt sich erst einschalten, wenn du eingetragen hast, wer die steuerliche Behandlung des Guthabens geklärt hat und wann. Nimmst du den Eintrag zurück, beginnen keine neuen Käufe mehr. Bereits begonnene Zahlungen werden weiter gebucht.

### Überweisungen und Prüffälle

- Eine geprüfte Überweisung buchst du mit **Überweisung buchen**. Dafür brauchst du deine Verkäuferangaben und die Rechnungsangaben der Organisation. Dieselbe Bankreferenz bucht nie zweimal. Du musst dafür kein Mitglied der Organisation sein.
- Über Erstattungen entscheidest du in der **Übersicht** des Betreibers. Der Antrag steht unter **Zu tun**. Gib einen Grund an, die Organisation sieht ihn auch. Jede Entscheidung steht mit Person, Zeitpunkt und Begründung in der Aktivität der Organisation.
- Lehnt Polar oder Stripe den Zugang vor der Erstattung ab, siehst du den Grund beim Antrag und beim Konto. Ersetze den Schlüssel oder erteile das fehlende Recht. Du kannst denselben Antrag sofort wieder freigeben, solange kein früherer Versuch ungeklärt ist.
- Kann die App eine freigegebene Erstattung etwa eine Stunde lang nicht absenden, erscheint sie wieder zur Entscheidung. Der Betrag bleibt gesperrt. Lehnt Stripe eindeutig ab, erscheint sie sofort wieder. Hast du bei Polar schon alles selbst erstattet, wird das beim nächsten Versuch gebucht. Eine erneute Freigabe sucht zuerst nach einer schon vorhandenen Erstattung. Bei eigenen Verkäufen über Stripe kannst du den Betrag auch selbst überweisen und mit der Bankreferenz buchen.
- Hat der Anbieter die Erstattung angenommen, bleibt der Betrag bis zum passenden Beleg gesperrt. Die ursprüngliche Zahlung oder eine andere Teilerstattung schließt den Auftrag nicht ab. Auch wenn der Anbieter die Erstattung zwischenzeitlich nicht anzeigt, wird sie nicht erneut gesendet.
- Bleibt die Antwort von Polar nach dem Absenden aus, prüft die App den Auftrag weiter und hält den Betrag gesperrt. Sie sendet den Auftrag nicht automatisch erneut. Findet sie bei zwei Prüfungen keine Erstattung, frühestens nach 24 Stunden und mit mindestens einer Stunde Abstand, kannst du wieder entscheiden. Öffne vor einer erneuten Freigabe die angezeigte Bestellung bei Polar und bestätige, dass dort keine Erstattung steht. Die App hält fest, wer das wann geprüft hat.
- Antwortet Stripe nicht eindeutig, etwa nach einem Abbruch oder Serverfehler, kann die Erstattung schon unterwegs sein. Die Entscheidung ist dann gesperrt, und beim Antrag stehen der Grund und der Zeitpunkt, ab dem du auch ohne Antwort entscheiden kannst. Die Anfrage läuft bis zu 23 Stunden mit demselben Schlüssel weiter. Danach liest die App nur noch und bucht eine gefundene Erstattung von allein. Findet sie zweimal keine, frühestens 24 Stunden nach dem letzten Auftrag und mit einer Stunde Abstand, bist du wieder dran. Vor einer neuen Freigabe oder einer eigenen Überweisung öffnest du die Zahlung bei Stripe und bestätigst, dass dort keine Erstattung steht. Person und Zeitpunkt werden festgehalten.
- Schickt die Bank eine Erstattung später zurück, steht der Betrag dem Kunden wieder als Guthaben zur Verfügung.
- Solange ein Streitfall offen ist, kann die Organisation nichts ausgeben.
- Passen Betrag und Bestellung nicht zusammen, wird nichts gebucht und ein Prüffall erscheint.
- Wechselst du das Konto beim Anbieter, bleibt das alte lesbar, bis seine offenen Käufe erledigt sind.
