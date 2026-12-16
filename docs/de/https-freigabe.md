# Eine öffentliche HTTPS-Prüfung der eigenen Website freigeben

[English](../public-https.md) · [Betriebsanleitung](betrieb.md) · [Isoliertes Netzwerk](https-netz.md)

> **Normale Crawls brauchen keine Freigabe.** Seit [ADR 0008](../adr/0008-site-crawl.md) startet jedes Mitglied mit Schreibrecht einen Crawl der Workspace-Website über **Site Audit → Neuer Crawl**, bis zu 5.000 Seiten. Diese Anleitung betrifft nur den optionalen Inhabernachweis, der **Inhaber bestätigt** zeigt, und geplante Prüfserien. Betreiber schalten den Abrufdienst wie unter [Abrufdienst für Website-Crawls](https-netz.md#abrufdienst-für-website-crawls) beschrieben ein.

Die öffentliche Prüfung ist anfangs ausgeschaltet. Du kannst weiterhin HTML-Dateien importieren. Lass den öffentlichen Abrufdienst vom Netz getrennt, bis du die [Netzwerkgrenzen](https-netz.md) unabhängig geprüft hast. Der Betreiberbefehl speichert die Freigabe und liefert ein Profil. Er richtet kein Netz ein und ruft keine Seiten ab.

## Nachweis auswählen

1. Melde dich mit dem Betreiberkonto der Installation an. Du musst zugleich Inhaber der Organisation mit vollem Zugriff sein. Der Auftragspreis muss null sein.
2. Lege für deine Website einen Workspace mit HTML-Import an. Öffne **Site Audit → HTTPS einrichten**. Prüfe Organisation, Workspace und den genauen Hostnamen. Dieser muss sich vom Hostnamen der Installation unterscheiden.
3. Wenn du eine Datei im Stammverzeichnis der Website veröffentlichen kannst, verwende die Prüfdatei. Dieser Weg funktioniert ohne Google, Besuchermessung, CMS-Konto oder Datenkauf.
4. Für den Nachweis über Google [verbinde die Search Console](betrieb.md#google-search-console) mit deinem eigenen Konto. Wähle die Property für den exakten Hostnamen, entweder `sc-domain:<hostname>` oder `https://<hostname>/`. Bei jedem Start prüft der Dienst für genau diese Property die Berechtigung `siteOwner`. Eine übergeordnete Domain, ein Unterverzeichnis, das freigegebene Konto eines anderen Mitglieds, ein Analyseskript oder ein gespeicherter Bericht reichen dafür nicht aus.

## Eine HTTPS-Adresse freigeben

Übernimm beide IDs aus dem Einrichtungsdialog. Gib als `HTTPS_ORIGIN` die kanonische HTTPS-Adresse der Website in Kleinbuchstaben an, ohne abschließenden Schrägstrich, Pfad, Port oder Parameter. Verwende bei internationalisierten Domains die ASCII-Schreibweise. Bestätige nur eine eigene Website, die du prüfen darfst. Wähle für jede Freigabe genau einen der beiden Wege.

### Prüfdatei

Gib als `PRIVATE_DIR` einen vorhandenen privaten Ordner für diese Freigabe an. Der Befehl erzeugt darin eine einzelne Datei. Bereits vorhandene Dateien bleiben unverändert.

```sh
node dist/cf.mjs approve-public-https --home "$HOME/crawl/instance" \
  --email "$OWNER_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" \
  --origin "$HTTPS_ORIGIN" --minutes 60 --verification-directory "$PRIVATE_DIR" --confirm
```

Veröffentliche ausschließlich `crawl-foundry-verification.txt` im Stammverzeichnis der Website. Liefere die Datei unter `/crawl-foundry-verification.txt` mit Status 200 und `Content-Type: text/plain` aus. Deaktiviere für diesen Pfad Weiterleitungen, Komprimierung, Anmeldung und Zwischenspeicherung. Die robots.txt muss die Website und die Prüfdatei erlauben. Lass die 64 kleinen Hexadezimalzeichen unverändert. Am Ende ist ein Zeilenumbruch mit LF oder CRLF erlaubt. Die Freigabe speichert nur den Hashwert. Bei Verlust brauchst du eine neue Freigabe.

### Search Console

Lass den Verzeichnisparameter weg, um das verbundene Google-Konto zu nutzen.

```sh
node dist/cf.mjs approve-public-https --home "$HOME/crawl/instance" \
  --email "$OWNER_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" \
  --origin "$HTTPS_ORIGIN" --minutes 60 --confirm
```

### Abrufdienst einschalten

Beide Befehle geben das Browserprofil aus. Bewahre das JSON und die darin enthaltene `approvalId` vertraulich auf. Hinterlege das vollständige JSON beim isolierten Abrufdienst als `CF_PUBLIC_HTTPS_PROFILE`. Richte zusätzlich die [Netzwerkfreigabe](https-netz.md) mit einer öffentlichen Kontaktadresse ein. Lass die HTTP-Vorschau und das [HTTPS-Labor](https-labor.md) ausgeschaltet. Sobald der Worker das passende Profil bestätigt, erscheint für das Betreiberkonto **Website über HTTPS prüfen**.

Standardmäßig gilt die Freigabe 1 bis 1440 Minuten und jeder Start erfordert eine Bestätigung. Je Host kann organisationsübergreifend nur eine Freigabe aktiv sein. Eine Erneuerung erzeugt eine neue ID. Aktualisiere dafür beide Einstellungen des Abrufdienstes.

## Jeden Lauf einzeln bestätigen

Prüfe die HTTPS-Adresse, die Prüfdatei oder Property, den Ablaufzeitpunkt und das Seitenlimit. Bestätige deine Inhaberschaft und den Abruf für diesen Lauf. Wähle **Prüfung starten**. Beim Dateinachweis darf der isolierte Dienst zunächst ausschließlich die robots.txt und die festgelegte Datei abrufen. Beide dürfen nicht weiterleiten. Die Prüfdatei ist auf 66 Byte begrenzt und erscheint in keinem Bericht. Fehlt die Datei, stimmt ihr Inhalt nicht oder entfällt die Inhaberberechtigung bei Google, erlischt die Freigabe. Netzwerkfehler blockieren diesen Start. Warte vor einer erneuten Dateiprüfung mindestens zehn Sekunden.

Der Server prüft die Inhaberschaft bei jedem neuen Lauf. Jede Bestätigung gilt eine Minute und kann nur einmal in der auslösenden Sitzung verwendet werden. Ab Annahme des Auftrags gilt der Nachweis höchstens drei Minuten. Der Worker prüft die lokale Berechtigung vor jeder Namensauflösung, jedem Abruf, der Verlängerung des laufenden Auftrags und der Veröffentlichung. Widerrufe die Freigabe vor Ort, sobald sich die Inhaberschaft ändert.

Eine Einzelprüfung liest bis zu 5.000 HTML-Seiten derselben HTTPS-Adresse. Das Formular schlägt 500 vor. Der Fortschritt zeigt geprüfte und geplante Seiten. Nach einem Neustart des Workers setzt die Prüfung bei den erfassten Seiten fort, ohne sie erneut abzurufen. Der Betreiber kann [isoliertes JavaScript-Rendering](renderer.md) für bis zu zehn Seiten je manuell bestätigtem Lauf ergänzen. Pro Host sind organisationsübergreifend ein laufender Auftrag und höchstens 100 öffentliche Starts je UTC-Tag möglich. Auch abgebrochene Versuche zählen. Niedrigere Installationsgrenzen gelten weiterhin. HTML-Importe bleiben getrennt und behalten ihre Quellenangabe.

### Den Crawl eingrenzen

Öffne **Klicktiefe und Pfade** bei einer öffentlichen Einzelprüfung oder einer neuen Serie mit einem Seitenlimit von mindestens zwei. Die Startseite wird immer abgerufen. Sie zählt als Tiefe 0. Direkte Links und Einträge aus der Sitemap beginnen bei 1. Weiterleitungen erhöhen die Tiefe nicht. Das Seitenlimit gilt weiterhin.

Für einen Blog trägst du unter **Nur Seiten unter diesen Pfaden** zum Beispiel `/blog` ein. Mit **Diese Pfade auslassen** kannst du `/blog/archiv` ausschließen. Der Crawler berücksichtigt dann `/blog` und seine Unterseiten. Er überspringt das Archiv und `/blogger`. Er ruft nur Seiten auf, die er über zulässige Links oder die gewählte Sitemap erreicht. Ein Eintrag allein löst keinen Abruf aus.

- Trage bis zu 50 einbezogene und 100 ausgeschlossene kurze öffentliche Pfade ein, je einen pro Zeile, ohne Parameter, Domain oder Platzhalter. Groß- und Kleinschreibung zählen. Bei Überschneidungen haben Ausschlüsse Vorrang.
- Die Auswahl begrenzt HTML-Seiten und ihre Weiterleitungen. Ausschlüsse sperren zusätzlich Skripte und Sitemap-Dateien. Die vorgeschriebenen Prüfungen von robots.txt und Inhaberschaft bleiben aktiv.
- Die Auswahl gilt für diesen Auftrag einschließlich eines möglichen HTML-Teilergebnisses. Bestätige Änderungen erneut. Das Ergebnis gilt als teilweise erfasst. Der Bericht zeigt die Klicktiefe und die Anzahl der Regeln. Eine Serie nutzt nur die Auswahl, die du beim Planen triffst. Nachprüfungen übernehmen keine Auswahl.

### Freie Plätze mit Seiten aus der Sitemap belegen

Bei einer Einzelprüfung oder einer neuen Serie mit einem Seitenlimit von mindestens zwei kannst du die Sitemap hinzunehmen. Die Option ist standardmäßig aus. Hat die Startseite zu wenige interne Links, liest der Dienst `/sitemap.xml` und höchstens zwei gleichartige Dateien aus einem [Sitemap-Index](https://www.sitemaps.org/protocol.html). Dafür stehen innerhalb der Gesamtlaufzeit höchstens zwölf Sekunden zur Verfügung. Zulässig sind unkomprimierte UTF-8-XML-Dateien bis je 512 KiB vom selben HTTPS-Ursprung. Verschachtelte Indizes, Weiterleitungen, Abfrageparameter und fremde Hosts sind ausgeschlossen. Robots-Regeln und Zugriffsprüfungen bleiben wirksam.

Die Sitemap liefert zusätzliche Kandidaten im gleichen Seitenlimit. Sie erzeugt keine künstlichen Links. Der Beleg zur Startseite zeigt das Ergebnis. Im URL-Detail erkennst du Seiten aus der Sitemap. Bei unbrauchbarem XML bleiben die bereits geprüften Seiten als Teilergebnis verfügbar. Bei einer Nachprüfung lässt sich die Option nicht zuschalten. Eine Serie liest die Sitemap nur, wenn du sie beim Planen ausgewählt hast.

### Ressourcenstatus prüfen

Bei einer HTML-Einzelprüfung mit öffentlicher Freigabe kannst du **Ressourcenstatus prüfen** auswählen. Die Option ist standardmäßig aus. Die Vorschau nennt bis zu acht zusätzliche Dateiabrufe für 0 €. Bestätige sie zusammen mit Inhaberschaft und Abruf für diesen Lauf.

Der Dienst fragt dann je Lauf für höchstens acht unterschiedliche lokale Bild-, CSS- und JavaScript-Pfade den HTTP-Status ab. Infrage kommen nur die bis zu vier Referenzen, die das URL-Detail je geprüfter HTML-Seite bereits anzeigt. Jeder Pfad muss zur selben HTTPS-Adresse gehören und eine statische Dateiendung haben. Pfade, die Zugangsdaten enthalten könnten, bleiben ausgeschlossen. Pfadauswahl, Ausschlüsse und robots.txt gelten wie für Seiten. Dafür können zusätzliche Abgleiche mit der robots.txt nötig sein. Pro Pfad erfolgt höchstens ein zusätzlicher GET-Abruf. Liegt für denselben Pfad bereits eine Seitenmessung vor, verwendet der Bericht ihren Status. Nach den Antwort-Headern schließt der Dienst die Verbindung. Er folgt keinen Weiterleitungen und wiederholt keinen Abruf. Dateiinhalte werden weder gespeichert noch geprüft. Für diese Abrufe stehen innerhalb der Gesamtlaufzeit höchstens zwölf Sekunden zur Verfügung.

Serien, JavaScript-Rendering, Nachprüfungen und Prüfprofile nutzen diese Option nie. Im URL-Beleg siehst du den gemessenen Status unter **Leistung → Bilder und Ressourcen**. Der HTTP-Code stammt aus der gemessenen Antwort. Fehlt ein verwertbares Ergebnis, etwa wegen der Abrufgrenze oder einer robots.txt-Regel, erscheint **Status nicht messbar**. Ob die Datei erreichbar ist, bleibt dann offen. Bei ausgeschalteter Prüfung entfällt die Statusanzeige. Ältere Berichte enthalten für Dateien noch keinen HTTP-Status. Die Option erzeugt keine Befunde und ändert keine Bewertung.

## HTTP-Status in der Übersicht

**HTTP-Status der geprüften URLs** in der Übersicht des Site Audits ordnet die geprüften Seiten den Gruppen 2xx, 3xx, 4xx, 5xx und **Ohne Messung** zu. Jede Seite zählt einmal mit ihrer letzten HTTP-Antwort. Einzelne Weiterleitungsschritte und Dateien aus der Ressourcenprüfung zählen nicht mit. Wähle 4xx oder 5xx, um das passend gefilterte Seiteninventar zu öffnen.

## Eine begrenzte Serie planen

Wähle eine Serie nur, wenn du auch künftig Inhaber der Website bleibst. Ergänze den Betreiberbefehl für den gewählten Nachweis um eine der folgenden Optionen. Mit `--minutes` legst du die Dauer fest. Das Profil enthält den festen Ablaufzeitpunkt.

| Betreiberoption   | Minuten     | Prüfungen |
| ----------------- | ----------- | --------- |
| `--repeat hourly` | 70–1440     | 2–7       |
| `--repeat daily`  | 1450–10080  | 2–7       |
| `--repeat weekly` | 10090–40320 | 2–4       |

1. Für bis zu vier wöchentliche Prüfungen innerhalb von 28 Tagen verwendest du beispielsweise `--repeat weekly --minutes 40320`. Übernimm das neue Profil einschließlich `cadence` unverändert. Aktualisiere zusätzlich die Netzwerkfreigabe. Der Befehl allein plant keine Termine.
2. Melde dich mit demselben Betreiber- und Inhaberkonto an. Öffne **Site Audit → HTTPS-Prüfungen planen**. Wähle die erste Minute in UTC und die Anzahl. Der letzte Termin muss mindestens fünf Minuten vor Ablauf liegen. Alle Termine bleiben auch bei Zeitumstellungen in UTC. Wähle das **Seitenlimit je Termin** mit höchstens 25 Seiten. Unter **Klicktiefe und Pfade** und bei der Sitemap kannst du die Serie wie oben beschrieben eingrenzen. Gespeicherte Prüfprofile und Einstellungen aus Einzelprüfungen gelten hier nicht. Eine Serie liest HTML ohne JavaScript-Rendering. Der Dialog zeigt die Höchstzahl der Seiten je Termin und für die ganze Serie. Bestätige Adresse, Seitenlimit, Pfade, Sitemap, Nachweis, Rhythmus und Termine in einem Schritt. Diese Einstellungen gelten für jeden Termin und lassen sich nach dem Speichern nicht mehr ändern. Ein Serienprofil erlaubt genau einen Prüfplan. Einzelstarts und Nachprüfungen brauchen eine eigene Freigabe.
3. Lass den isolierten Abrufdienst, Worker und Server laufen. Die Serie läuft auch nach der Abmeldung weiter. Anmeldedaten aus deiner Sitzung werden dafür nicht gespeichert. Vor jedem Termin prüft der Dienst die aktuellen Rechte, die ursprüngliche Freigabe, die Inhaberschaft und die verfügbaren Limits erneut. Der Dateinachweis oder die Inhaberprüfung über die Search Console ist jedes Mal erforderlich. Jede Prüfung liest höchstens so viele Seiten wie das gespeicherte Seitenlimit. Früher angelegte Serien behalten ihre gespeicherten Einstellungen und laufen ohne Pfadregeln und Sitemap. Die Serie reserviert kein Geld. Die üblichen Nutzungsgrenzen werden je angenommenem Auftrag reserviert und abgerechnet.
4. Im **HTTPS-Prüfplan** siehst du jeden Termin. Nach fünf Minuten verfällt ein versäumter Start. Bei fehlgeschlagenem Nachweis, unerreichbarem Dienst oder ausgeschöpften Limits entsteht eine Lücke. Es gibt keine Nachholtermine und keine automatische Verlängerung. Ein ungültiger Nachweis oder der Verlust der Berechtigung stoppt die Serie. **Prüfplan stoppen → Widerrufen** beendet die Freigabe einschließlich ausstehender Nachweise. Der Abbruch eines einzelnen Auftrags lässt spätere Termine bestehen. Für andere Termine oder den Neustart einer gestoppten Serie brauchst du eine neue Freigabe.

## Wenn eine Prüfung vorzeitig endet

Im Prüfverlauf siehst du, wie jeder Lauf geendet hat. Ein Teilbericht ist nur bei einer bestätigten Einzelprüfung oder einem Serientermin möglich, der HTML ohne JavaScript-Rendering liest. Nachprüfungen erzeugen nie einen. Während eines solchen Laufs sichert der Dienst die geprüften Seiten nach der ersten Seite, nach jeder fünften Seite und am Seitenlimit.

- Wird der Worker beendet, erreicht er sein Zeitlimit oder geht sein Prozess verloren, kann der Lauf als **Abgebrochen · Teilbericht** enden. Der Bericht enthält nur die Seiten der letzten Sicherung. Später geprüfte Seiten fehlen und für andere Seiten liegt kein Befund vor. Gegenüber einem vollständigen Lauf gilt er als abweichende Abdeckung.
- Fehlt eine Sicherung oder gelten Zugriff, Inhabernachweis oder Freigabe nicht mehr, endet der Lauf ohne Bericht als fehlgeschlagen oder blockiert.
- Brichst du den Auftrag ab oder widerrufst du die Freigabe, entsteht kein Teilbericht, auch wenn bereits Seiten gesichert waren.

Ein Teilbericht gehört zum ursprünglichen Auftrag. Es wird nichts erneut abgerufen und ein früherer Abruf wird nie fortgesetzt. Gesicherte Zwischenstände werden mit dem Ende des Auftrags gelöscht. Um die Website erneut zu prüfen, starte oben im Site Audit eine neue Prüfung oder warte auf den nächsten Serientermin. Weise den Besitz wie gewohnt nach und bestätige den Start. Eine neue Prüfung startet nie automatisch.

## Profile, Hinweise und Prüfregeln

**Prüfprofile** speichern Seitenlimit, Pfade, Sitemap-Auswahl und Rendering für spätere Einzelprüfungen derselben Website. Verwalter können bis zu fünf Profile mit eindeutigen Namen bis 60 Zeichen anlegen. Ein Profil füllt nur das Formular einer Einzelprüfung aus, nie das einer Serie. Es enthält weder Nachweis noch Zustimmung und kann keine Prüfung starten, planen oder nachprüfen. Ein Profil mit Rendering funktioniert nur, solange der Betreiber das Rendering aktiviert hat. Hat jemand zuvor Änderungen gespeichert, öffne den Dialog erneut und prüfe die aktuellen Werte.

**Prüfhinweise** erscheinen nur in der App. Es werden keine E-Mails oder Nachrichten an andere Dienste versendet. Verwalter legen fest, wer die Hinweise sieht (Verwalter, alle mit Schreibzugriff oder alle Mitglieder der Website), welche Anlässe gelten und ob geplante Prüfungen eine eigene Regel erhalten. Anlässe sind fehlgeschlagene, blockierte oder ungeklärte Läufe, Abbrüche, Teilergebnisse, ausgefallene oder abgelehnte Termine und eine Befundanzahl von 1 bis 10.000 je Prüfung. Gezählt werden nur Fehler oder Fehler und Warnungen zusammen. Die Hinweise werden beim Abruf ausgewertet. Geänderte Regeln gelten daher auch für frühere Prüfungen. Die Liste zeigt bis zu 20 Hinweise aus den letzten 100 abgeschlossenen Läufen.

**Regelsatz 4** prüft kanonische Zielseiten, Sprachversionen und Rückverweise anhand der Seiten desselben Laufs. Fehlt die Messung eines Ziels, bleibt es ungeprüft. Weitere Prüfungen betreffen Weiterleitungsketten ab zwei Schritten, Meta-Refresh und kurze Hauptinhalte. Bei Titeln, Beschreibungen, H1-Überschriften und Haupttexten zählen nur Duplikate auf indexierbaren Seiten, deren kanonische URL auf keine andere Seite verweist. Der Textvergleich setzt mindestens 100 Wörter voraus. Ein Hinweis auf kurze Inhalte setzt einen ausgewiesenen Hauptbereich mit weniger als 50 Wörtern auf einer indexierbaren Seite voraus. Leere Bereiche, die ein Skript füllen kann, sind ausgenommen.

Das URL-Detail zeigt bis zu vier Beispielpfade je Beleggruppe. Pfade, die Zugangsdaten enthalten könnten, bleiben verborgen. Dadurch kann etwa `key-visual.png` in der Bildanzahl enthalten sein, ohne als Beispiel zu erscheinen. Fehlende Abmessungen bleiben als unbekannt gekennzeichnet.

Vergleiche bleiben zurückhaltend. Frühere Läufe behalten ihre ursprüngliche Regelversion und erhalten keine neuen Befunde. Zwischen den Versionen 2, 3 und 4 werden nur unveränderte Regeln verglichen. Neue Regeln gegenüber einem älteren Lauf sowie abweichende Quelle, Domain, Abdeckung oder Seitenlimit gelten als nicht vergleichbar. Befunde zwischen Seiten sind außerdem nicht vergleichbar, wenn sich Pfadauswahl oder Sitemap-Auswahl unterscheiden.

Wähle im Verlauf zwei Prüfungen und öffne **Strukturierte Daten beider Läufe**. Die Ansicht zeigt, wie viele der gemessenen Seiten JSON-LD enthalten. Ungeprüfte Seiten stehen separat. Wähle eine Zahl, um die zugehörigen URLs dieses Laufs zu prüfen. Der Vergleich nutzt gespeicherte Messwerte. Unterschiede können auch entstehen, wenn sich der Seitenbestand geändert hat. Bei eingeschränkten Pfaden, einem Import oder abweichender Messgrundlage siehst du die beiden Stände ohne berechnete Veränderung.

## Schwach verlinkte Seiten finden

Öffne im Bericht **Links** und dann **Klicktiefe**. Unter **Interne Linkstärke** kannst du nach **Nur eine Quellseite** oder **Ohne Link aus dem Inhalt** filtern. Die Zahl der Quellseiten öffnet die eingehenden Links. Die URL führt zum kürzesten gemessenen Klickpfad. Prüfe bei einer Seite, die nur über das Menü erreichbar ist, ob ein Link in einem verwandten Artikel sinnvoll wäre.

Jede andere geprüfte Seite zählt einmal, auch wenn sie in Menü und Haupttext auf dasselbe Ziel verweist. Links von der Seite auf sich selbst zählen nicht. Nur bei einem vollständigen Lauf mit ausgewerteter Sitemap und ohne Pfad- oder Tiefenbeschränkung lassen sich Sitemap-URLs ohne eingehende Links gesondert auswählen. Die Einstiegsseite ist davon ausgenommen. Prüfe vor einer Änderung, ob außerhalb der erfassten Seiten noch ein Link existiert.

### Passende Quellseiten finden

Öffne im URL-Beleg einer schwach verlinkten Unterseite **Links → Quellseiten vorschlagen**. Das Audit sucht im neuesten vollständigen Lauf nach Seiten mit ähnlichen Begriffen, die noch nicht auf das Ziel verweisen. Es lädt den Seitenbestand erst nach dem Klick. Öffne einen Vorschlag, um den Kontext auf der Quellseite zu überprüfen. Der Vorschlag ändert die Website nicht.

Bei einem Teilbericht, eingeschränktem Prüfumfang, fehlendem geeignetem Titel oder unvollständigen Linkbelegen erklärt die Ansicht, warum sie keine Vorschläge macht. Das gilt auch, wenn die eingehenden Links mehr als 20 Gruppen umfassen.

### Linktexte und interne Autorität prüfen

**Häufigste interne Linktexte** unter **Links** gilt für alle Einträge des aktuellen Filters, nicht nur für die sichtbare Tabellenseite. Die Übersicht nennt die zehn häufigsten Texte mit Vorkommen, Quell- und Zielseiten. Weitere unterschiedliche Texte, unbekannte Texte und leere Linktexte stehen getrennt. Es zählen nur Links zwischen geprüften URLs. Die Übersicht nutzt die gespeicherten Links und ruft nichts ab. Prüfe, ob häufige Texte ihr Ziel verständlich beschreiben.

**Klicktiefe** und das Seitendetail zeigen zusätzlich die interne Autorität. Sortiere nach hohen oder niedrigen Werten zuerst. Der Wert von 0 bis 100 ist ein Perzentil innerhalb des Linkgraphen dieser Prüfung. Werte nahe 0 gehören zu den am schwächsten verlinkten Seiten, Werte nahe 100 zu den am stärksten verlinkten. Links aus dem Inhalt zählen mehr als Links aus Menü und Fußzeile. Es zählen nur geprüfte indexierbare HTML-Seiten. Der Wert ist keine Kennzahl einer Suchmaschine und berücksichtigt keine Links außerhalb der Prüfung. Ein Teilstand zeigt eine Stichprobe. Ein niedriger Wert ist ein Anlass zu prüfen, ob redaktionell passende Seiten auf diese Seite verweisen. Bei zu wenigen Seiten oder Links erscheint kein Wert.

## Leistung nach URL-Gruppe vergleichen

Öffne im Site Audit den Bereich **Leistung**. Ist deine eigene Besucherstatistik verbunden, gruppiert **Performance nach URL-Gruppe** die Seiten aus dem gespeicherten Besucherbericht. Die Ansicht hängt weder vom Crawl noch von der HTTPS-Freigabe ab. Sie zeigt eine Stichprobe. Es zählen nur öffentliche Pfade mit Besuchen unter den ersten 100 Seiteneinträgen. Seiten weiter unten im Bericht fehlen.

Wähle unter **Gruppieren nach** eine Variante.

- **Verzeichnis** nutzt die erste Verzeichnisebene. `/blog/news` und `/blog/tipps` gehören zu `/blog/`. Die Startseite und Seiten ohne Verzeichnis bilden eigene Gruppen.
- **URL-Muster** fasst Pfade mit gleicher Tiefe und gleichen festen Verzeichnissen zusammen. Jahre, Nummern und IDs werden zu Platzhaltern wie `{Jahr}`, `{Nummer}` und `{ID}`. Der letzte Abschnitt eines tieferen Pfads wird zu `{Name}`. `/blog/2024/rueckblick` und `/blog/2023/tipps` teilen sich ein Muster. `/blog/tipps` hat ein eigenes.

Beide Varianten lesen nur die URL. Welches Template im CMS eine Seite nutzt, erkennen sie nicht. Jede Gruppe zeigt, wie viele URLs einen P75-Wert haben, wie viele davon gut, mittel oder schlecht abschneiden und den niedrigsten und höchsten P75. Einen Gruppendurchschnitt gibt es nicht. Jede URL zählt einmal mit ihrem eigenen gemessenen P75. Wähle eine Gruppe, um ihre URLs zu sehen und nach Bewertung zu filtern.

Die Gruppierung nutzt gespeicherte Messwerte und löst keinen neuen Abruf aus. **Gespeicherte Werte neu anzeigen** lädt nur die vorhandenen Werte. URLs ohne gespeicherte Daten zeigen **Keine Seitenwerte gespeichert**. Wenn du die Quelle aktualisieren darfst, kannst du mit **Seitenwerte abrufen** einzelne URLs nacheinander abfragen. URLs ohne P75 bleiben unbewertet.

## Zugriff beenden

Öffne den Dialog zur öffentlichen Prüfung. Wähle **HTTPS-Freigabe widerrufen** und dann **Widerrufen**. Das Betreiberkonto kann die genaue ID auch lokal zurückziehen.

```sh
node dist/cf.mjs revoke-public-https --home "$HOME/crawl/instance" \
  --email "$OWNER_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" \
  --grant "$APPROVAL_ID"
```

Stoppe den isolierten Abrufdienst, entferne beide öffentlichen Einstellungen und starte ihn wieder ohne Netzwerk. Eine bereits übertragene Anfrage kann noch beantwortet werden. Weitere Abrufe und die Veröffentlichung erfordern eine gültige Freigabe. Vorhandene Berichte behalten ihre Quellenangabe und die üblichen Zugriffsrechte.

Entferne die veröffentlichte Prüfdatei am Ende der Freigabe. Das Löschen der Datei allein stoppt keinen laufenden Auftrag. Nach Ablauf, Widerruf, Wiederherstellung oder einer Änderung der Mitgliedschaft brauchst du eine neue Freigabe. Änderungen an der Google-Verbindung oder Modulkonfiguration machen auch eine Google-Freigabe ungültig. Wartende Aufträge übernehmen keine Ersatzfreigabe. Ein altes Browserprofil kann keine Freigabe erneuern.
