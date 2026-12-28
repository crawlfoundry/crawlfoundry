# Updates from source · Updates aus dem Quellcode

Status · Accepted · Angenommen

## English

A release names its tested predecessors and proves its origin with signatures. A package built on the operator's own computer has neither, and until a release every commit carries the same version. We do not weaken the signed path for it. A self-built package gets its own rules, and signed or published packages never use them.

`tools/package.mjs --update HOME` writes `source.json` beside the controller. It names the one installation, the exact images that installation runs and the commit it was built from. A new package without this entry installs or restores, but never updates. The release check refuses the entry, so it cannot be signed.

- **Newer.** The installed commit must lie in the history of the new source. The packager checks this with Git and the controller compares the commit with the one the installation recorded. Installations from before this record need the same programs, new migrations or a higher version instead. Uncommitted changes cannot be told apart from older ones.
- **Database.** The applied migrations must be an exact beginning of the new list. Backup, trial restore, migration and resuming are the steps of the signed update.
- **Service files.** The installation records the digest of every file its build delivered. These files count as unchanged and are replaced. Any other difference stops the update.

The new package is built in `.build/update` and takes the place of `dist` only after the update succeeded. An interrupted update therefore continues with the package it began with, and the prior package stays in `.build/previous` for the way back.

## Deutsch

Eine veröffentlichte Version nennt ihre geprüften Vorgänger und belegt ihre Herkunft mit Signaturen. Ein selbst gebautes Paket hat beides nicht, und bis zu einer Veröffentlichung tragen alle Commits dieselbe Version. Der signierte Weg wird dafür nicht gelockert. Eigenbauten haben eigene Regeln, die signierte und veröffentlichte Pakete nie benutzen.

`tools/package.mjs --update HOME` legt `source.json` neben den Controller. Darin stehen die eine Installation, ihre laufenden Images und der Commit, aus dem sie gebaut wurde. Ein Paket ohne diesen Eintrag installiert oder stellt wieder her, aktualisiert aber nie. Die Prüfung vor einer Veröffentlichung lehnt den Eintrag ab, er kann also nicht signiert werden.

- **Neuer.** Der installierte Commit muss in der Historie des neuen Quellcodes liegen. Das prüft der Paketbau mit Git, und der Controller vergleicht den Commit mit dem der Installation. Installationen aus der Zeit davor brauchen stattdessen dieselben Programme, neue Migrationen oder eine höhere Version. Änderungen ohne Commit lassen sich nicht von älteren unterscheiden.
- **Datenbank.** Die angewendeten Migrationen müssen genau der Anfang der neuen Liste sein. Sicherung, Probe, Migration und Fortsetzung sind die Schritte des signierten Updates.
- **Dienstdateien.** Die Installation merkt sich den Prüfwert jeder Datei aus ihrem Paket. Diese Dateien gelten als unverändert und werden ersetzt. Jede andere Abweichung hält das Update an.

Das neue Paket entsteht in `.build/update` und tritt erst nach dem erfolgreichen Update an die Stelle von `dist`. Ein unterbrochenes Update setzt deshalb mit demselben Paket fort, und das bisherige bleibt für den Rückweg in `.build/previous`.
