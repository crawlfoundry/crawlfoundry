# Schriftliche Freigabe für einen Cloud-Modellauftrag

Diese Freigabe gilt nur für `maker_instruction` auf einer eigenen `cloud`-Installation. Sie erlaubt der Plattform, für genau einen Workspace einen Auftrag mit dem festgelegten Modell anzubieten. Sie startet keinen Lauf und bucht kein Geld. Die [Cloud-Guthabenfreigabe](kontoauszug.md) und die einzelne Auftragsbestätigung bleiben erforderlich.

## Unterlagen und Geltungsbereich prüfen

Der aktive Installationsbetreiber benötigt Eigentümerrechte für alle Workspaces der Organisation. Prüfe vorab drei getrennte Originale in dieser Reihenfolge.

1. Die schriftliche Verkäuferfreigabe deckt den genannten Workspace, das Produkt, die Obergrenze und den Zeitraum ab.
2. Die Modellbedingungen erlauben die vorgesehene Nutzung mit diesem Konto und Modell.
3. Die Kundenhinweise entsprechen dem konkret angebotenen Auftrag.

Prüfe Aussteller, Gültigkeit und Inhalt unabhängig. Behalte die Originale privat. Jeder Beleg muss eine eigene lokale reguläre Datei mit 1 Byte bis 16 MiB sein. Die drei SHA-256-Prüfsummen müssen sich unterscheiden. Sie belegen die verwendeten Dateistände und bestätigen keinen Aussteller. Übergib keine Zugangsdaten, Anmeldedaten oder Modellschlüssel.

Lege eine private Datei `terms.json` mit genau den folgenden Feldern an. Ersetze die Platzhalter und Beispielzahlen. `expiresAt` ist ein UTC-Unix-Zeitstempel in Millisekunden. Er muss in der Zukunft liegen, höchstens 24 Stunden entfernt und spätestens am Ende der Guthabenfreigabe.

```json
{
  "id": "<neue UUID der Verkäuferfreigabe>",
  "epoch": "<UUID der aktuellen Installation>",
  "organization": "<UUID der Organisation>",
  "workspace": "<UUID des Workspaces>",
  "approvalId": "<UUID der aktiven Cloud-Guthabenfreigabe>",
  "accountId": "<grantId des geprüften OpenRouter-Profils>",
  "accountVersion": 3,
  "maximumCents": 500,
  "expiresAt": 1800000000000,
  "model": "anthropic/claude-opus-5.5",
  "channel": "cloud",
  "product": "maker_instruction"
}
```

Verwende für `accountVersion` die getestete Version der Modelleinstellung und für `model` die exakte ID aus dem [Plattformkatalog](../../packages/contracts/src/agent-contract.ts). Die Zahlungsdaten stehen separat in der Guthabenfreigabe. `maximumCents` begrenzt den einzelnen Auftrag in ganzen EUR-Cent von 1 bis 1.000.000. Das tatsächliche Angebot bleibt zusätzlich durch das Briefing und 500 Cent begrenzt. Modellbudget und Guthaben müssen ausreichen.

## Freigeben und widerrufen

Führe den Befehl lokal aus. Die Reihenfolge der drei Dateien bestimmt ihre Zuordnung. Das Befehlszeilenprogramm übergibt die Prüfsummen zusammen mit den geprüften Feldern an den lokalen Betreiberprozess. Die Originale und Pfade bleiben auf dem Host.

```sh
node cf.mjs approve-agent-seller --home DIR --email OPERATOR --organization ORG --workspace SITE \
  --receipt SELLER --receipt MODEL --receipt DISCLOSURE --confirm < terms.json
```

`approved` bestätigt die Freigabe. Nach einem Verbindungsabbruch kannst du dieselbe unveränderte Anfrage mit derselben ID und denselben Originalen wiederholen. `same` bestätigt die bereits gespeicherte Freigabe. Für jeden Workspace darf nur eine aktive Freigabe bestehen.

Zum Widerruf dient die `id` der Verkäuferfreigabe. Die Guthabenfreigabe behält ihren eigenen Widerrufsweg.

```sh
node cf.mjs revoke-agent-seller --home DIR --email OPERATOR --organization ORG --workspace SITE \
  --grant SELLER_ID --confirm
```

`revoked: true` bestätigt den Widerruf. Bei `false` wurde keine passende offene Freigabe geändert. Prüfe in diesem Fall die IDs und den letzten bestätigten Stand. Verwende bei geänderten Unterlagen oder nach einem Modellkontowechsel eine neue ID. Prüfe unklare Abbuchungen über den [Belegabgleich](agent-reconciliation.md).
