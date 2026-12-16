# Eine isolierte HTTPS-Testwebsite freigeben

[English](../https-lab.md) · [Betriebsanleitung](betrieb.md) · [Öffentliche HTTPS-Freigabe](https-freigabe.md)

Das optionale Profil prüft bis zu 25 HTML-Seiten auf einer eigenen synthetischen Testwebsite. Es ist anfangs ausgeschaltet. Öffentliche Websites und JavaScript-Rendering bleiben gesperrt.

## Labor vorbereiten

Richte in einer getrennten Testinstallation eine Website für den HTML-Import ein, etwa `garden.example`. Die Anwendung selbst braucht einen anderen Hostnamen. Der Betreiber muss aktiver Inhaber der Organisation mit vollem Zugriff sein. Der Auftrag muss kostenlos sein.

Stelle ein geprüftes, isoliertes Linux-Netz nur für den Browserdienst, den DNS-Server des Labors und die synthetische HTTPS-Website bereit. Verwende für alle drei denselben Slot zwischen 0 und 31. Die [Slot-Zuordnung](../../packages/contracts/src/fetch.ts) legt die Adressen fest. Der Browser braucht genau eine Netzwerkschnittstelle und eine einzelne Route in das Teilnetz ohne Gateway. Verbinde ihn ausschließlich über den lokalen Socket mit dem Worker. DNS muss den freigegebenen Namen auf die Zieladresse im Slot auflösen. Das Zertifikat muss zum Namen passen und von einer Zertifizierungsstelle stammen, der der Browser bereits vertraut.

Netz, DNS, Zertifikate und Zielserver stellt die CLI nicht bereit. Das Standardprofil von Compose aktiviert diesen Weg nicht. Lasse das Profil ausgeschaltet, bis du die Isolierung geprüft hast. Für statische Dateien steht die [isolierte HTTP-Vorschau](betrieb.md) separat bereit.

## Freigeben und prüfen

Verwende die E-Mail-Adresse des Inhabers und die genauen IDs von Organisation und Workspace. Bestätige nur eine HTTPS-Adresse mit der Endung `.example` oder `.test`, ohne Port, Pfad oder abschließenden Schrägstrich. Beim Wechsel der Adresse verlieren bestehende Leseschlüssel des Workspace ihre Gültigkeit.

```sh
node dist/cf.mjs approve-https-lab --home "$HOME/crawl/instance" \
  --email "$OWNER_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" \
  --origin https://garden.example --slot 4 --minutes 60 --confirm
```

Bewahre die JSON-Ausgabe geschützt auf. Für den Widerruf brauchst du die `approvalId`. Setze die vollständige Ausgabe unverändert als `CF_HTTPS_PROFILE` nur im isolierten Browserdienst. Lasse `CF_PREVIEW_ORIGIN` und `CF_PREVIEW_SLOT` ungesetzt. Starte den Browserdienst. Sobald der Worker das passende Profil meldet, kannst du im Workspace einen Site Audit starten.

Die Freigabe gilt 1 bis 1440 Minuten. Eine Verlängerung erzeugt eine neue ID und erfordert das neue Browserprofil. Bereits gestartete oder wartende Aufträge können die neue Freigabe nicht übernehmen. Nach Ablauf, Entzug der Inhaberrechte oder einer Wiederherstellung sind weitere Abrufe und die Veröffentlichung des Ergebnisses gesperrt. Vorhandene Berichte bleiben mit den bisherigen Zugriffsrechten lesbar.

## Widerrufen und zum HTML-Import zurückkehren

```sh
node dist/cf.mjs revoke-https-lab --home "$HOME/crawl/instance" \
  --email "$OWNER_EMAIL" --organization "$ORG_ID" --workspace "$WORKSPACE_ID" \
  --grant "$APPROVAL_ID"
```

Verwende auch nach Ablauf die letzte Freigabe-ID. Entferne `CF_HTTPS_PROFILE` im Browserdienst und starte ihn neu. Stelle Leseschlüssel bei Bedarf neu aus.
