# Bing Webmaster Tools verbinden

Crawl Foundry liest Klicks, Impressionen, Suchanfragen, Seiten, Index und Links deiner Website bei Bing. Die Zahlen stehen unter **Übersicht → Suche** neben der Search Console. Sie werden nie zu Google gezählt und sind kein Suchvolumen.

## Voraussetzungen

- Deine Website ist in den [Bing Webmaster Tools](https://www.bing.com/webmasters) bestätigt.
- Der Betreiber hat Bing [einmal eingerichtet](#für-betreiber). Sonst zeigt die Zeile **Auf dieser Installation noch nicht eingerichtet**.
- Du darfst Verbindungen der Website verwalten.

## Verbinden

1. Öffne die Einstellungen der Website, dann **Verbindungen**, und wähle **Bing verbinden**.
2. Wähle **Bei Bing anmelden** und melde dich mit dem Microsoft-Konto an, in dem die Website bestätigt ist.
3. Nach der Rückkehr holt Crawl Foundry die ersten Werte.

Crawl Foundry verlangt nur Leserecht. Teilst du die Anmeldung mit den Verwaltern der Organisation, verbinden sie weitere Websites aus demselben Konto ohne neue Anmeldung.

Du kannst auch unter **Übersicht → Suche** beginnen: **Bing verbinden** steht dort neben Google, und nach der Anmeldung kommst du an dieselbe Stelle zurück.

Danach kommen neue Zahlen einmal am Tag von selbst. **Werte abrufen** holt sie sofort, höchstens einmal je Minute.

## Google und Bing zusammen lesen

**Übersicht → Suche** zeigt beide Quellen auf einmal.

- Jede Quelle hat ihre vier Zahlen und ihren eigenen Verlauf. Wähle Klicks, Impressionen, Klickrate oder Position bei einer von ihnen, und beide Verläufe folgen.
- Die Tabelle nennt je Suchanfrage und Seite Klicks, Veränderung und Position bei Google und bei Bing. **Vorsprung bei Bing** zählt, wie viele Plätze du bei Bing weiter vorn stehst.
- **Bei Bing weiter vorn**, **Bei Google weiter vorn** und **Nur bei Bing** grenzen die Tabelle ein. Weiter vorn heißt mehr als einen Platz Unterschied.
- Ein Klick auf eine Zeile öffnet den Verlauf bei beiden nebeneinander.
- Unter der Tabelle stehen die Seiten im Index, die Links und die Fehler beim Abrufen durch Bing.

Google zählt nach Tagen, Bing nennt Suchanfragen und Seiten je Woche. Deshalb nimmt Bing die ganzen Wochen, die dem gewählten Zeitraum am nächsten kommen. Die Zeile am Ende nennt beide Zeiträume. Kombinationen aus Suchanfrage und Seite, Länder und Geräte kommen nur von Google.

Ist nur Bing verbunden, stehen seine Zahlen allein. Der Export enthält die Zahlen beider Quellen in getrennten Spalten.

## Wenn keine neuen Werte kommen

Die Zeile der Verbindung nennt den Grund und den nächsten Schritt. Gespeicherte Werte bleiben lesbar.

- **Die Anmeldung bei Bing gilt nicht mehr**: Wähle **Neu anmelden**. Bis dahin ruht der automatische Abruf. Die neue Anmeldung gilt für alle Websites, die mit ihr lesen.
- **Bing hat nicht geantwortet** oder **nimmt keine weiteren Abrufe an**: Crawl Foundry versucht es innerhalb einer guten Stunde dreimal und am nächsten Tag wieder.
- **Bing hat den Zugang dieser Installation abgelehnt**: Das kann nur der Betreiber beheben.

Archivierte Websites und Websites ohne das Modul Search Console bleiben außen vor. Holst du sie zurück, geht der Abruf innerhalb einer Stunde weiter.

## Was gespeichert wird

| Daten                   | Takt bei Bing | Gespeichert                                                                        |
| ----------------------- | ------------- | ---------------------------------------------------------------------------------- |
| Klicks und Impressionen | täglich       | 16 Monate                                                                          |
| Index und Crawling      | täglich       | 16 Monate                                                                          |
| Suchanfragen und Seiten | wöchentlich   | 16 Monate, je Woche und Art bis zu 1.000 Zeilen mit den meisten Klicks             |
| Links                   | laufend       | Letzter Stand, verlinkende Seiten nur für die zehn am häufigsten verlinkten Seiten |

Adressen mit Zugangsdaten und Adressen anderer Websites werden verworfen. **Verbindung trennen** löscht alle Werte von Bing endgültig. Nutzt keine andere Website die Anmeldung, wird auch sie gelöscht. Widerrufen kannst du den Zugriff zusätzlich in deinem Microsoft-Konto.

## Über Programme lesen

Ein [verbundenes Programm](mcp.md) braucht Rechte im Bereich Search Console. Verbinden kann nur eine Person in der App.

| Werkzeug            | Was es tut                                                                                                                                                                  | Recht    | REST unter `/api/v1/sites/{siteId}`                                                    |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------- |
| `bing_performance`  | `summary` Klicks, Index und Verbindung, dazu `queries`, `pages`, `links`. `compare` stellt Suchanfragen oder Seiten neben Google, `course` liest eine davon Woche für Woche | `read`   | `GET /search-console/bing`, dazu `/queries`, `/pages`, `/links`, `/compare`, `/course` |
| `search_sync`       | Holt neue Werte, `action: bing`                                                                                                                                             | `run`    | `POST /search-console/bing/runs`                                                       |
| `search_disconnect` | Trennt Bing und löscht die Werte, `action: bing`                                                                                                                            | `delete` | `DELETE /search-console/bing`                                                          |

Ist die Anmeldung abgelaufen, steht unter `connection.state` der Wert `sign_in`, und `missing` nennt die Werte mit dem Grund `not_connected`, auch wenn ältere noch da sind.

Jede Antwort nennt `bing` als Quelle, `compare` nennt beide. Zeiträume zählen in ganzen Wochen vom neuesten Stand zurück, weil Bing Suchanfragen und Seiten je Woche liefert.

## Für Betreiber

Der Zugang ist kostenlos und gilt für alle Websites der Installation.

1. Öffne die [Bing Webmaster Tools](https://www.bing.com/webmasters), dann **Settings → API Access → OAuth Client**. Lies dort die Bedingungen von Microsoft, bevor du ihnen zustimmst.
2. Lege einen Client mit der Rücksprungadresse `https://DEINE-ADRESSE/api/v1/bing/callback` an.
3. Trage Client-ID und Client-Schlüssel unter **Einstellungen → Betreiber → Anbieter → Bing Webmaster Tools** ein.

Einen kostenlosen Verbindungstest bietet Bing dafür nicht an. Ob der Client stimmt, zeigt die erste Anmeldung. Lehnt Bing ihn später ab, bekommst du eine Mail am Tag. Entfernst du ihn, bleiben gespeicherte Werte lesbar, neue Abrufe enden. Microsoft beschreibt den Ablauf unter [OAuth für Bing Webmaster](https://learn.microsoft.com/en-us/bingwebmaster/oauth2).
