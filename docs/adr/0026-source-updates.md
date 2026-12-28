# Updates from source · Updates aus dem Quellcode

Status · Accepted · Angenommen

## English

A release names its tested predecessors and proves its origin with signatures. A package built on the operator's own computer has neither, and until a release every commit carries the same version. We do not weaken the signed path for it. A self-built package gets its own rules, and signed or published packages never use them.

`tools/package.mjs --update HOME` writes `source.json` beside the controller. It names the one installation, the exact images that installation runs and the commit it was built from. A new package without this entry installs or restores, but never updates. The release check refuses the entry, so it cannot be signed.

- **Newer.** The installed commit must lie in the history of the new source. The packager checks this with Git and the controller compares the commit with the one the installation recorded. Installations from before this record need the same programs, new migrations or a higher version instead, and the original service files come from the package they were installed with. Uncommitted changes cannot be told apart from older ones.
- **Database.** The applied migrations must be an exact beginning of the new list. Backup, trial restore, migration and resuming are the steps of the signed update.
- **Service files.** The installation records the digest of every file its build delivered. These files count as unchanged and are replaced, also those of services that are switched off. Any other difference stops the update.
- **Images.** Another PostgreSQL image stops the update, and so does another Umami image while tracking is on. Both need a transition of their own, as in the signed update.

Packages are kept, not moved. Each one lies in `.build/packages` under its build ID, and only the record of the installation decides which one starts it. `dist` is a copy for the documented commands and schedules. Its controller continues in the stored package of the installation it is called for. We first used one shared `dist` with one prior package beside it. With two installations in a checkout or after a way back, that pair held the wrong package. An interrupted update names its package in the journal, and a backup is reported together with the package that wrote its data. Without its package the controller refuses to start or change an installation that runs another build, and one run at a time works in a checkout. The price is about 25 MB for every build, which nobody deletes automatically, because the checkout does not know every installation and backup.

## Deutsch

Eine veröffentlichte Version nennt ihre geprüften Vorgänger und belegt ihre Herkunft mit Signaturen. Ein selbst gebautes Paket hat beides nicht, und bis zu einer Veröffentlichung tragen alle Commits dieselbe Version. Der signierte Weg wird dafür nicht gelockert. Eigenbauten haben eigene Regeln, die signierte und veröffentlichte Pakete nie benutzen.

`tools/package.mjs --update HOME` legt `source.json` neben den Controller. Darin stehen die eine Installation, ihre laufenden Images und der Commit, aus dem sie gebaut wurde. Ein Paket ohne diesen Eintrag installiert oder stellt wieder her, aktualisiert aber nie. Die Prüfung vor einer Veröffentlichung lehnt den Eintrag ab, er kann also nicht signiert werden.

- **Neuer.** Der installierte Commit muss in der Historie des neuen Quellcodes liegen. Das prüft der Paketbau mit Git, und der Controller vergleicht den Commit mit dem der Installation. Installationen aus der Zeit davor brauchen stattdessen dieselben Programme, neue Migrationen oder eine höhere Version, und ihre ursprünglichen Dienstdateien kommen aus dem Paket der Installation. Änderungen ohne Commit lassen sich nicht von älteren unterscheiden.
- **Datenbank.** Die angewendeten Migrationen müssen genau der Anfang der neuen Liste sein. Sicherung, Probe, Migration und Fortsetzung sind die Schritte des signierten Updates.
- **Dienstdateien.** Die Installation merkt sich den Prüfwert jeder Datei aus ihrem Paket. Diese Dateien gelten als unverändert und werden ersetzt, auch die von ausgeschalteten Diensten. Jede andere Abweichung hält das Update an.
- **Images.** Ein anderes PostgreSQL-Image hält das Update an, bei eingeschalteter Besucherzählung auch ein anderes Umami-Image. Beides braucht wie beim signierten Update einen eigenen Übergang.

Pakete bleiben liegen und werden nicht verschoben. Jedes liegt unter seiner Build-Kennung in `.build/packages`, und nur der Vermerk der Installation entscheidet, welches sie startet. `dist` ist eine Kopie für die beschriebenen Befehle und Zeitpläne. Sein Controller macht im abgelegten Paket der Installation weiter, für die er aufgerufen wird. Zuerst gab es ein gemeinsames `dist` und daneben ein bisheriges Paket. Bei zwei Installationen in einem Ordner oder nach einem Rückweg lag dort das falsche. Ein unterbrochenes Update nennt sein Paket im Journal, und zu jeder Sicherung wird das Paket genannt, das ihre Daten geschrieben hat. Fehlt ihr Paket, startet und ändert der Controller keine Installation, die einen anderen Build nutzt, und in einem Ordner arbeitet immer nur ein Aufruf. Der Preis sind etwa 25 MB je Build. Niemand löscht sie automatisch, weil der Ordner nicht jede Installation und jede Sicherung kennt.
