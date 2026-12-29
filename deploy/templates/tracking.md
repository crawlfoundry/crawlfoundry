# Internal website analytics

The optional `tracking` profile runs [Umami 3.5.1](https://github.com/umami-software/umami/releases/tag/v3.5.1) on the internal database network. The seven default services stay unchanged. No external analytics account is required.

## Enable and check

Complete setup, start the installation and use the matching controller. Replace `DIR` with the private installation directory.

```sh
node cf.mjs tracking --home DIR
node cf.mjs status --home DIR
```

For offline use, first transfer the pinned Linux amd64 image from the [official registry](https://github.com/umami-software/umami/pkgs/container/umami). The manifest and image ID are recorded under `umami` in `templates/images.json`. Use `node cf.mjs tracking --home DIR --offline` to forbid downloads. The profile allows 768 MiB for the analytics service. Allow additional space for PostgreSQL, encrypted archives and temporary restores.

The controller creates the separate `cf_umami` database, uses a temporary migration login, disables the seed administrator and generates a non-admin account for the app. It verifies login and the tracker before restarting the app. Credentials are in separate read-only files under `DIR/secrets`. Keep both directories private. Do not publish the Umami port, create a reverse proxy for it or run the upstream startup script. [Telemetry and update checks](https://docs.umami.is/docs/environment-variables) are disabled.

Check `tracking.state` for `enabled`, `tracking.authenticated` for `true` and `services.umami` for `healthy`. In the website's visitor view, connect Crawl Foundry tracking, install the generated snippet with consent handling and verify a visit after consent. Visitors must be able to reach the installation's HTTPS origin. Forwarded visitor IP headers are ignored. Visitors using similar devices can therefore be grouped together. If setup is interrupted in `preparing`, correct the reported problem and repeat the same command before backup or update.

## Disable, update and recover

```sh
node cf.mjs tracking --home DIR --disable
```

This stops the collector, removes the service and its credentials, and locks database access. It keeps existing data. Enabling again generates fresh credentials. The separate `providers` command controls external connections.

Use the normal `snapshot`, `verify-backup`, `update` and `restore` workflow. After setup, encrypted archives also include the tracking database while disabled. The two database snapshots start separately. Events arriving during a backup may fall on different sides of that boundary. Updates retain the pinned profile. A restore imports both databases, changes the account passwords, locks database access and leaves tracking disabled. After reconciliation and `resume`, explicitly enable tracking again. Keep the original source connected. Disconnecting it removes its saved reports. In the visitor view, choose **Fix**, check the domain and choose **Reuse counter**. Replace the old script and verify a visit after consent. If the check fails, confirm that Umami still has the original website ID and domain.

# Interne Besucheranalyse

Das optionale Profil `tracking` betreibt [Umami 3.5.1](https://github.com/umami-software/umami/releases/tag/v3.5.1) im internen Datenbanknetz. Die sieben Standarddienste bleiben unverändert. Du brauchst kein externes Analysekonto.

## Aktivieren und prüfen

Schließe die Einrichtung ab, starte die Installation und verwende den Controller der installierten Version. Ersetze `DIR` durch das private Installationsverzeichnis.

```sh
node cf.mjs tracking --home DIR
node cf.mjs status --home DIR
```

Für den Offlinebetrieb überträgst du zuerst das festgelegte Linux-Image für amd64 aus der [offiziellen Registry](https://github.com/umami-software/umami/pkgs/container/umami). Manifest und Image-ID stehen in `templates/images.json` unter `umami`. Mit `node cf.mjs tracking --home DIR --offline` verhinderst du Downloads. Für den Analysedienst sind bis zu 768 MiB vorgesehen. Plane zusätzlich Platz für PostgreSQL, verschlüsselte Sicherungen und temporäre Wiederherstellungen ein.

Der Controller legt die eigene Datenbank `cf_umami` an. Er verwendet für Migrationen einen vorübergehenden Zugang, sperrt das voreingestellte Administratorkonto und erzeugt für die App einen technischen Nutzer ohne Administratorrechte. Er prüft die Anmeldung und das Skript vor dem Neustart der App. Die Zugangsdaten liegen in getrennten, schreibgeschützten Dateien unter `DIR/secrets`. Halte beide Verzeichnisse privat. Veröffentliche den Umami-Port weder direkt noch über einen Proxy. Verwende ausschließlich den Controller zum Starten. [Telemetrie und Updateprüfung](https://docs.umami.is/docs/environment-variables) sind abgeschaltet.

Prüfe, ob `tracking.state` auf `enabled`, `tracking.authenticated` auf `true` und `services.umami` auf `healthy` steht. Verbinde in der Besucheransicht deiner Website das Crawl-Foundry-Tracking. Binde das erzeugte Skript mit Einwilligungssteuerung ein und prüfe einen Besuch nach Zustimmung. Die HTTPS-Adresse der Installation muss für Besucher erreichbar sein. Weitergeleitete IP-Adressen werden ignoriert. Dadurch können Besucher mit ähnlichen Geräten zusammengefasst werden. Bleibt die Einrichtung im Zustand `preparing`, behebe die gemeldete Ursache und wiederhole vor Sicherung oder Update denselben Befehl.

## Deaktivieren, aktualisieren und wiederherstellen

```sh
node cf.mjs tracking --home DIR --disable
```

Der Befehl beendet die Erfassung, entfernt den Dienst und seine Zugangsdaten und sperrt den Datenbankzugang. Vorhandene Daten bleiben erhalten. Bei erneuter Aktivierung entstehen neue Zugangsdaten. Externe Verbindungen steuerst du getrennt über `providers`.

Nutze wie gewohnt `snapshot`, `verify-backup`, `update` und `restore`. Nach der Einrichtung umfasst die verschlüsselte Sicherung die Tracking-Datenbank auch bei deaktiviertem Profil. Beide Datenbanksicherungen starten separat. Währenddessen eintreffende Ereignisse können daher in den beiden Datenbanken unterschiedlich erfasst sein. Updates behalten das festgelegte Profil bei. Eine Wiederherstellung importiert beide Datenbanken, erneuert die Passwörter, sperrt den Datenbankzugang und lässt Tracking deaktiviert. Aktiviere das Profil nach Abgleich und `resume` ausdrücklich erneut. Lass die bisherige Quelle verbunden. Beim Trennen löschst du ihre gespeicherten Berichte. Wähle in der Besucheransicht **Beheben**, prüfe die Domain und wähle **Zähler übernehmen**. Ersetze das alte Skript und prüfe einen Besuch nach Einwilligung. Schlägt die Prüfung fehl, kontrolliere in Umami, ob Website-ID und Domain noch übereinstimmen.
