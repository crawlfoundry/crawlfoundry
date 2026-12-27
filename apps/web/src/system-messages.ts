// The system page of the operator: backups, services and the few commands for the server.
export const systemMessages = {
  syBackupNow: ['Jetzt sichern', 'Back up now'],
  syLast: ['Zuletzt gesichert', 'Last backup'],
  syChecked: ['Zuletzt geprüft', 'Last checked'],
  syNext: ['Nächste Sicherung', 'Next backup'],
  syKept: ['Gespeicherte Stände', 'Backups kept'],
  syKeptSize: ['{count} mit {size}', '{count} using {size}'],
  syNever: ['Noch nie', 'Never'],
  syNow: ['Jetzt', 'Now'],
  syNoneKept: ['Noch keine', 'None yet'],
  syNoNext: [
    'Der nächste Termin steht erst fest, wenn der Sicherungsdienst läuft.',
    'The next time is known once the backup service is running.',
  ],

  syFine: ['Alles gesichert', 'Everything is backed up'],
  syFineText: [
    'Crawl Foundry sichert jeden Tag von allein und prüft jede Sicherung.',
    'Crawl Foundry backs up every day on its own and checks every backup.',
  ],
  syByHand: ['Von Hand gesichert und geprüft', 'Backed up by hand and checked'],
  syOffText: ['Automatische Sicherungen sind ausgeschaltet.', 'Automatic backups are switched off.'],
  syOffTitle: ['Automatische Sicherungen sind ausgeschaltet', 'Automatic backups are switched off'],
  syOffAgain: [
    'Schalte sie auf dem Server ein. Sonst kommt kein neuer Stand dazu.',
    'Switch them on at the server. Otherwise no new backup is added.',
  ],
  syOffDo: [
    'Automatische Sicherungen sind ausgeschaltet. Schalte sie auf dem Server ein.',
    'Automatic backups are switched off. Switch them on on the server.',
  ],
  syNoneText: [
    'Automatische Sicherungen gibt es in dieser Version nicht.',
    'This version has no automatic backups.',
  ],
  syNoneDo: [
    'Diese Version sichert nicht von allein. Erstelle eine Sicherung von Hand.',
    'This version does not back up on its own. Create a backup by hand.',
  ],
  syAsked: ['Sicherung vorgemerkt', 'Backup requested'],
  syAskedText: ['Sie startet in wenigen Sekunden.', 'It starts within seconds.'],
  syFirst: ['Die erste Sicherung folgt', 'The first backup is coming up'],
  syWaits: ['Die Sicherung wartet auf offene Aufträge', 'The backup is waiting for open jobs'],
  syWaitsText: [
    'Sie startet von allein, sobald keine Aufträge mehr offen sind.',
    'It starts on its own once no jobs are open.',
  ],
  syRuns: ['Sicherung läuft', 'Backup in progress'],
  syRunsText: [
    'Danach wird sie geprüft. Du kannst normal weiterarbeiten.',
    'It is checked afterwards. You can keep working as usual.',
  ],
  sySilent: ['Der Sicherungsdienst antwortet nicht', 'The backup service is not responding'],
  syRestart: ['Starte Crawl Foundry auf dem Server neu.', 'Restart Crawl Foundry on the server.'],
  syNotAsked: ['Die Sicherung ließ sich nicht vormerken', 'The backup could not be requested'],

  syWordAsked: ['Vorgemerkt', 'Requested'],
  syWordSoon: ['Folgt', 'Coming up'],
  syWordLate: ['Überfällig', 'Overdue'],
  syWordLook: ['Bitte prüfen', 'Needs a look'],

  sySpace: ['Für die Sicherung fehlt Speicherplatz', 'There is not enough space for the backup'],
  sySpaceDo: [
    'Gib auf dem Server Platz frei und sichere dann erneut.',
    'Free up space on the server, then back up again.',
  ],
  syKey: [
    'Der Wiederherstellungsschlüssel fehlt oder passt nicht',
    'The recovery key is missing or does not match',
  ],
  syKeyDo: [
    'Lege ihn auf dem Server zurück an seinen Platz. Ohne ihn lässt sich keine Sicherung öffnen.',
    'Put it back in its place on the server. No backup opens without it.',
  ],
  syExport: ['Die Daten ließen sich nicht sichern', 'The data could not be backed up'],
  syExportDo: [
    'Sichere erneut. Hilft das nicht, starte Crawl Foundry auf dem Server neu.',
    'Back up again. If that does not help, restart Crawl Foundry on the server.',
  ],
  syCheckStart: ['Die Prüfung konnte nicht starten', 'Verification could not start'],
  syCheckStartDo: [
    'Die Installation ist möglicherweise beschädigt. Lade das Abbild neu oder aktualisiere es.',
    'The installation may be damaged. Download the image again or update it.',
  ],
  syRestore: [
    'Die neue Sicherung ließ sich nicht wiederherstellen',
    'The new backup could not be restored',
  ],
  syRestoreDo: [
    'Die letzte geprüfte Sicherung bleibt erhalten. Sichere erneut.',
    'The last checked backup is kept. Back up again.',
  ],
  syCopyFailed: [
    'Die Kopie am zweiten Ort ist fehlgeschlagen',
    'The copy to the second location failed',
  ],
  syCopyDo: [
    'Prüfe, ob das Laufwerk angeschlossen ist, Platz hat und sich beschreiben lässt.',
    'Check that the drive is connected, has space and can be written to.',
  ],
  syInterrupted: ['Die letzte Sicherung wurde unterbrochen', 'The last backup was interrupted'],
  syInterruptedDo: [
    'Sichere erneut und lass den Server dabei laufen.',
    'Back up again and keep the server running meanwhile.',
  ],
  syPending: ['Offene Aufträge verhindern die Sicherung', 'Open jobs are blocking the backup'],
  syCrawling: [
    'Offene Website-Prüfungen verhindern die Sicherung',
    'Open website audits are blocking the backup',
  ],
  syPendingDo: [
    'Sie wartet seit mehr als sechs Stunden. Sieh nach, was noch offen ist.',
    'It has been waiting for more than six hours. See what is still open.',
  ],
  sySales: [
    'Ungeklärte Connect-Verkäufe verhindern die Sicherung',
    'Unresolved Connect sales are blocking the backup',
  ],
  sySalesDo: [
    'Kläre sie auf dem Server, der sie abgewickelt hat.',
    'Settle them on the server that handled them.',
  ],
  sySalesOpen: ['Connect-Verkäufe laufen noch', 'Connect sales are still in progress'],
  sySalesOpenDo: [
    'Die Sicherung startet von allein, sobald ihre Belege da sind.',
    'The backup starts on its own once their receipts have arrived.',
  ],
  syTooLarge: [
    'Die Daten sind zu groß für die tägliche Sicherung',
    'The data is too large for the daily backup',
  ],
  syTooLargeDo: [
    'Ein Lauf würde mehr als 19 Stunden dauern. Richte eine eigene Sicherung ein.',
    'One run would take more than 19 hours. Set up a backup of your own.',
  ],
  syArchive: ['Eine ältere Sicherung ist beschädigt', 'An older backup is damaged'],
  syArchiveDo: [
    'Die neueste Sicherung ist geprüft. Sieh dir auf dem Server die ältere Datei und den Schlüssel an.',
    'The newest backup is checked. Look at the older file and the key on the server.',
  ],
  syFuture: ['Eine Sicherung trägt ein Datum in der Zukunft', 'A backup is dated in the future'],
  syFutureDo: [
    'Prüfe die Uhrzeit des Servers und lege diese Datei woanders ab: {file}',
    'Check the clock of the server and move this file elsewhere: {file}',
  ],
  syLate: [
    'Seit 36 Stunden fehlt eine geprüfte Sicherung',
    'There has been no checked backup for 36 hours',
  ],
  syLateDo: [
    'Sichere jetzt. Hilft das nicht, starte Crawl Foundry auf dem Server neu.',
    'Back up now. If that does not help, restart Crawl Foundry on the server.',
  ],

  sySecond: ['Zweiter Ort', 'Second location'],
  sySecondOff: [
    'Lege jede Sicherung zusätzlich auf ein anderes Laufwerk. Dann übersteht sie auch einen kaputten Server.',
    'Keep every backup on another drive as well, so it survives a broken server.',
  ],
  sySecondFine: ['Zuletzt kopiert: {at}', 'Last copied: {at}'],
  sySecondNow: ['Die neueste Sicherung wird noch kopiert.', 'The newest backup is still being copied.'],
  sySecondNext: ['Die Kopie folgt nach der nächsten Sicherung.', 'The copy follows the next backup.'],
  sySecondAgain: ['Nächster Versuch: {at}', 'Next attempt: {at}'],
  sySecondWord: ['Kopiert', 'Copied'],
  syPlaceTitle: ['Zweiter Ort für Sicherungen', 'Second location for backups'],
  syPlaceStep: ['Ort', 'Location'],
  syPlaceText: [
    'Nimm ein anderes Laufwerk oder einen Ordner im Netzwerk. Lege den Ordner vorher an.',
    'Use another drive or a folder in your network. Create the folder first.',
  ],
  syPlaceField: ['Ordner auf dem Server', 'Folder on the server'],
  syPlaceHint: [
    'Der ganze Pfad, zum Beispiel /mnt/usb/daily',
    'The full path, for example /mnt/usb/daily',
  ],
  syCommandStep: ['Befehl', 'Command'],
  syPlaceDo: [
    'Führe den Befehl einmal auf dem Server aus. Danach kopiert Crawl Foundry jede Sicherung von allein.',
    'Run the command once on the server. After that Crawl Foundry copies every backup on its own.',
  ],
  syPlaceKey: [
    'Bewahre den Wiederherstellungsschlüssel getrennt von den Kopien auf.',
    'Keep the recovery key apart from the copies.',
  ],

  syHow: ['So geht’s', 'Show how'],
  syGuide: ['Anleitung', 'Guide'],
  syWay: ['Art der Installation', 'Kind of installation'],
  syWayPackage: ['Quellcode oder Paket', 'Source or package'],
  syWayImage: ['Docker-Image', 'Docker image'],
  syWherePackage: [
    'Im Ordner der Installation ausführen. Hast du beim Installieren diese Option genutzt, ergänze sie:',
    'Run it in the folder of the installation. If you installed with this option, add it:',
  ],
  syWhereImage: [
    'Hast du beim Installieren diese Option genutzt, ergänze sie:',
    'If you installed with this option, add it:',
  ],
  syDoStart: ['Crawl Foundry neu starten', 'Restart Crawl Foundry'],
  syDoStartText: [
    'Der Befehl startet alle Dienste, die gerade nicht laufen. Deine Daten bleiben, wie sie sind.',
    'The command starts every service that is not running. Your data stays as it is.',
  ],
  syDoBackup: ['Automatische Sicherung einschalten', 'Switch on automatic backups'],
  syDoBackupText: [
    'Danach sichert Crawl Foundry jeden Tag von allein und prüft jede Sicherung.',
    'After that Crawl Foundry backs up every day on its own and checks every backup.',
  ],
  syDoCrawl: ['Crawls einschalten', 'Switch on crawls'],
  syDoCrawlText: [
    'Danach lassen sich öffentliche Websites prüfen. Bleiben Crawls aus, hilft dir die Anleitung.',
    'After that public websites can be audited. If crawls stay off, the guide helps.',
  ],
  syDoSite: ['Seitenvorschau beenden', 'End the page preview'],
  syDoSiteText: [
    'Erst danach lassen sich öffentliche Websites wieder prüfen. Deine Dateien bleiben erhalten.',
    'Only then can public websites be audited again. Your files are kept.',
  ],

  syJobs: ['Aufträge', 'Jobs'],
  syJobsText: [
    'Arbeitet Prüfungen, Messungen und Zeitpläne ab.',
    'Works through audits, measurements and schedules.',
  ],
  syJobsDown: [
    'Neue Aufträge warten. Starte Crawl Foundry auf dem Server neu.',
    'New jobs are waiting. Restart Crawl Foundry on the server.',
  ],
  sySignal: ['Letztes Signal: {at}', 'Last signal: {at}'],
  syRender: ['JavaScript-Darstellung', 'JavaScript rendering'],
  syRenderText: [
    'Prüft Inhalte, die erst im Browser erscheinen.',
    'Checks content that appears only in the browser.',
  ],
  syRenderOff: ['Du hast die Darstellung ausgeschaltet.', 'You switched rendering off.'],
  syRenderMissing: ['Noch nicht verfügbar', 'Not yet available'],
  syRenderLater: [
    'Der Dienst fehlt in dieser Installation. Du kannst weiterhin HTML prüfen.',
    'This installation lacks the service. You can still check HTML.',
  ],
  syRenderHost: ['Auf diesem Rechner nicht möglich', 'Unavailable on this computer'],
  syRenderPlatform: ['Du brauchst Linux auf einem x64-Rechner.', 'You need Linux on an x64 computer.'],
  syRenderCpu: ['Du brauchst zwei freie Prozessorkerne.', 'You need two free CPU cores.'],
  syRenderMemory: ['Du brauchst 1 GiB freien Arbeitsspeicher.', 'You need 1 GiB of free memory.'],
  syRenderDisk: [
    'Gib 4 GiB Speicherplatz frei und versuche es erneut.',
    'Free up 4 GiB of disk space and try again.',
  ],
  syRenderStopped: [
    'Der Browser antwortet nicht. Starte Crawl Foundry neu. HTML kannst du weiter prüfen.',
    'The browser is not responding. Restart Crawl Foundry. You can still check HTML.',
  ],
  syRenderSandbox: [
    'Der geschützte Browser konnte dreimal nicht starten. Du kannst weiterhin HTML prüfen.',
    'The isolated browser failed to start three times. You can still check HTML.',
  ],
  syCrawls: ['Crawls', 'Crawls'],
  syCrawlsText: ['Prüft öffentliche Websites Seite für Seite.', 'Audits public websites page by page.'],
  syCrawlsDown: [
    'Der Abrufdienst antwortet nicht. Starte Crawl Foundry auf dem Server neu.',
    'The fetch service is not responding. Restart Crawl Foundry on the server.',
  ],
  syCrawlsOff: ['Crawls sind ausgeschaltet', 'Crawls are switched off'],
  syCrawlsOffDo: [
    'Öffentliche Websites lassen sich nicht prüfen. Schalte Crawls auf dem Server ein.',
    'Public websites cannot be audited. Switch crawls on on the server.',
  ],
  syCrawlsRest: [
    'Ruhen, solange die Seitenvorschau eingerichtet ist.',
    'On hold while the page preview is set up.',
  ],
  syAfterJobs: [
    'Lässt sich erst prüfen, wenn Aufträge wieder laufen.',
    'Can only be checked once jobs are running again.',
  ],
  syPreview: ['Seitenvorschau', 'Page preview'],
  syPreviewText: [
    'Zeigt deine HTML-Dateien ohne Internet.',
    'Serves your HTML files without the internet.',
  ],
  syPreviewNone: [
    'Nur nötig, wenn du eine Website vor der Veröffentlichung prüfen willst.',
    'Only needed to audit a website before it goes live.',
  ],
  syPreviewDown: ['Die Seitenvorschau antwortet nicht', 'The page preview is not responding'],
  sySuggest: ['Suchvorschläge', 'Search suggestions'],
  sySuggestText: [
    'Ergänzt in der Keyword-Recherche passende Begriffe, während du tippst.',
    'Adds matching terms in keyword research while you type.',
  ],
  sySuggestStopped: [
    'Starte Crawl Foundry auf dem Server erneut.',
    'Restart Crawl Foundry on the server.',
  ],
  sySuggestNone: [
    'Wähle einmal eine Quelle. Google geht ohne Konto und kostet nichts.',
    'Pick a source once. Google needs no account and costs nothing.',
  ],
  syUnreadText: [
    'Der Zustand ließ sich nicht abrufen. Prüfe es in einem Moment erneut.',
    'The state could not be read. Check again in a moment.',
  ],
  syOn: ['Eingeschaltet', 'On'],
  syOff: ['Ausgeschaltet', 'Off'],
  syDown: ['Läuft nicht', 'Not running'],
  syPaused: ['Pausiert', 'Paused'],

  syRestored: ['Wiederhergestellt', 'Restored'],
  syRestoredText: ['Stand der Sicherung: {at}', 'State of the backup: {at}'],
} as const
