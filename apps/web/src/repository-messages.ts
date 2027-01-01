// Changes of the website through GitHub: connect a project, approve and follow a change.
export const repositoryMessages = {
  // Column of the plan
  ghColumn: ['Live schalten', 'Go live'],
  ghColumnEmpty: ['Gerade wartet keine fertige Änderung.', 'No finished change is waiting.'],
  // Stage on a card of the plan
  ghReady: ['Wartet auf deine Freigabe', 'Waits for your approval'],
  ghReadyOther: ['Wartet auf Freigabe', 'Waits for approval'],
  ghUntested: ['Dateiänderung · nicht getestet', 'File change · not tested'],
  ghUntestedHint: [
    'Prüfe die Änderungen vor der Freigabe. Der Agent hat sie nicht ausgeführt.',
    'Review the changes before approval. The agent has not run them.',
  ],
  ghInProgress: ['Freigegeben, GitHub prüft', 'Approved, GitHub is checking'],
  ghOnGithub: ['Wartet auf GitHub', 'Waits for GitHub'],
  ghMerged: ['Zusammengeführt, wird geprüft', 'Merged, being checked'],
  ghNotLive: ['Zusammengeführt, noch nicht live', 'Merged, not live yet'],
  ghLive: ['Live und nachgeprüft', 'Live and verified'],
  ghStopped: ['Nicht live gegangen', 'Did not go live'],

  // What changes
  ghGoesLive: ['Das geht live auf {domain}', 'This goes live on {domain}'],
  ghWillMerge: ['Das wird zusammengeführt', 'This will be merged'],
  ghChanges: ['Diese Änderung', 'This change'],
  ghIsLive: ['Das ist jetzt live', 'This is live now'],
  ghBefore: ['Vorher', 'Before'],
  ghAfter: ['Nachher', 'After'],
  ghNothingBefore: ['Bisher leer', 'Empty'],
  ghRemoved: ['Wird entfernt', 'Is removed'],
  ghOnlyThis: ['Sonst ändert sich nichts.', 'Nothing else changes.'],
  ghOnlyThisHint: [
    'Crawl Foundry hat alle geänderten Dateien verglichen.',
    'Crawl Foundry compared all changed files.',
  ],
  ghMore: ['Außerdem wurde noch etwas geändert', 'Something else was changed too'],
  ghMoreHint: [
    'Der Agent hat das nicht erwähnt. Du gibst es mit frei.',
    'The agent did not mention it. You approve it too.',
  ],
  ghUnknownRest: [
    'Ob sich noch etwas ändert, ist nicht feststellbar',
    'Whether anything else changes cannot be determined',
  ],
  ghUnknownRestHint: [
    'Sieh dir die Änderung auf GitHub an, bevor du freigibst.',
    'Look at the change on GitHub before you approve.',
  ],

  // Approve
  ghAsking: ['GitHub wird gefragt', 'Asking GitHub'],
  ghMadeBy: ['{agent} hat das erarbeitet.', 'Prepared by {agent}.'],
  ghMadeFor: ['{agent} hat das für {amount} erarbeitet.', 'Prepared by {agent} for {amount}.'],
  ghPromise: [
    'Geht live, sobald die Prüfungen deiner Website bestanden sind und die Vorschau stimmt.',
    'Goes live once the checks of your website have passed and the preview is right.',
  ],
  ghPromiseMerge: [
    'Wird zusammengeführt, sobald die Prüfungen deiner Website bestanden sind und die Vorschau stimmt.',
    'Is merged once the checks of your website have passed and the preview is right.',
  ],
  ghPromisePull: [
    'Crawl Foundry öffnet dafür einen Pull Request. Zusammengeführt wird er auf GitHub.',
    'Crawl Foundry opens a pull request for it. It is merged on GitHub.',
  ],
  ghNoAuto: [
    'Dein Hoster veröffentlicht vielleicht nicht von selbst',
    'Your host may not publish by itself',
  ],
  ghNoAutoHint: [
    'Für den heutigen Stand deiner Website hat er GitHub keine Veröffentlichung gemeldet. Nach dem Zusammenführen musst du sie eventuell dort selbst veröffentlichen.',
    'It reported no release to GitHub for the current version of your website. After the merge you may have to publish it there yourself.',
  ],
  ghApproveLive: ['Freigeben und live stellen', 'Approve and go live'],
  ghApproveMerge: ['Freigeben und zusammenführen', 'Approve and merge'],
  ghApprovePull: ['Freigeben und Pull Request öffnen', 'Approve and open pull request'],
  ghLater: ['Später', 'Later'],
  ghOverrideLive: ['Trotzdem live stellen', 'Go live anyway'],
  ghOverrideMerge: ['Trotzdem zusammenführen', 'Merge anyway'],
  ghOverridePull: ['Trotzdem Pull Request öffnen', 'Open pull request anyway'],
  ghImprove: ['Nachbessern lassen', 'Have it improved'],
  ghRework: ['Neu erarbeiten lassen', 'Have it redone'],
  ghReviewAgain: ['Erneut zur Freigabe', 'Review again'],
  ghNotYours: [
    'Freigeben kann das eine Person, die diese Website verwaltet.',
    'Someone who manages this website can approve it.',
  ],
  ghGone: ['Dieser Vorschlag gilt nicht mehr', 'This proposal is no longer valid'],
  ghGoneHint: [
    'Die Aufgabe hat sich inzwischen geändert. Deine Website ist unverändert.',
    'The task has changed in the meantime. Your website is unchanged.',
  ],

  // Progress
  ghStepApproved: ['Freigegeben', 'Approved'],
  ghStepChecks: ['GitHub prüft Änderung und Vorschau', 'GitHub checks change and preview'],
  ghStepMerged: ['Zusammengeführt', 'Merged'],
  ghStepLive: ['Live und nachgeprüft', 'Live and verified'],
  ghFewMinutes: ['Dauert meist wenige Minuten', 'Usually takes a few minutes'],
  ghOnGithubStep: ['Wartet auf eine Person auf GitHub', 'Waits for a person on GitHub'],
  ghWaiting: ['Freigegeben, GitHub prüft noch', 'Approved, GitHub is still checking'],
  ghWaitingHint: [
    'Du kannst das Fenster schließen. Es geht von allein weiter.',
    'You can close this window. It continues by itself.',
  ],
  ghPullOpen: ['Der Pull Request ist offen', 'The pull request is open'],
  ghPullOpenHint: [
    'Deine Website ist unverändert. Sie kann sich erst ändern, wenn der Pull Request auf GitHub zusammengeführt ist.',
    'Your website is unchanged. It can only change once the pull request is merged on GitHub.',
  ],
  ghUnread: ['Die Vorschau lässt sich nicht lesen', 'The preview cannot be read'],
  ghUnreadHint: [
    'Ist sie bei Vercel geschützt, trage den Schlüssel in den Einstellungen unter GitHub ein. Ohne lesbare Vorschau wird nichts zusammengeführt.',
    'If Vercel protects it, enter the key in the settings under GitHub. Nothing is merged without a readable preview.',
  ],
  ghUnsure: ['GitHub hat noch nicht bestätigt', 'GitHub has not confirmed yet'],
  ghUnsureHint: [
    'Deine Freigabe ist gespeichert. Nichts wird doppelt gesendet.',
    'Your approval is saved. Nothing is sent twice.',
  ],
  ghSearching: ['Zusammengeführt, noch nicht bestätigt', 'Merged, not confirmed yet'],
  ghSearchingHint: [
    'Crawl Foundry sucht die Änderung jetzt auf {domain}.',
    'Crawl Foundry is now looking for the change on {domain}.',
  ],
  ghNotLiveHint: [
    'Auf {domain} ist die Änderung noch nicht zu sehen. Crawl Foundry sucht weiter.',
    'The change is not visible on {domain} yet. Crawl Foundry keeps looking.',
  ],
  ghNoRelease: [
    'Dein Hoster hat noch keine Veröffentlichung gemeldet. Falls sie nicht von selbst startet, veröffentliche die Website dort.',
    'Your host has not reported a release yet. If it does not start by itself, publish the website there.',
  ],
  ghCached: [
    'Die neue Fassung ist veröffentlicht, Besucher sehen aber noch die alte aus einem Zwischenspeicher.',
    'The new version is published, but visitors still see the old one from a cache.',
  ],
  ghPublishedOld: [
    'Dein Hoster hat veröffentlicht, die Seiten zeigen die Änderung aber noch nicht.',
    'Your host has published, but the pages do not show the change yet.',
  ],
  ghLiveHint: [
    'Crawl Foundry hat die Änderung auf {domain} gefunden. Geprüft: {time}.',
    'Crawl Foundry found the change on {domain}. Checked: {time}.',
  ],
  ghCheckAgain: ['Erneut prüfen', 'Check again'],
  ghOpenGithub: ['Auf GitHub ansehen', 'View on GitHub'],

  // Why it stopped. The website is unchanged in every case.
  ghStoppedChecks: ['Eine Prüfung ist fehlgeschlagen', 'A check has failed'],
  ghRulesUnreadable: ['Projektregeln nicht lesbar', 'Cannot read project rules'],
  ghRulesUnreadableHint: [
    'Bitte die Projektleitung, den Lesezugriff auf GitHub zu prüfen. Starte dann die Freigabe erneut.',
    'Ask the project owner to check read access on GitHub. Then review the change again.',
  ],
  ghRulesRestricted: ['GitHub lässt die Übernahme so nicht zu', 'GitHub blocks this merge'],
  ghRulesRestrictedHint: [
    'Prüfe auf GitHub, welche Übernahme erlaubt ist und welche Freigaben fehlen. Starte dann die Freigabe erneut.',
    'Check the allowed merge methods and required approvals on GitHub. Then review the change again.',
  ],
  ghStoppedChecksHint: [
    'Deine Website ist unverändert. Sieh dir die Ursache auf GitHub an oder lass den Agenten nachbessern.',
    'Your website is unchanged. See the cause on GitHub or have the agent improve it.',
  ],
  ghStoppedPreview: ['Die Vorschau zeigt etwas anderes', 'The preview shows something else'],
  ghStoppedPreviewHint: [
    'Die Änderung war dort nicht so zu sehen wie vorgeschlagen. Deine Website ist unverändert.',
    'The change did not show there as proposed. Your website is unchanged.',
  ],
  ghStoppedRevision: [
    'Deine Website hat sich inzwischen geändert',
    'Your website has changed in the meantime',
  ],
  ghStoppedRevisionHint: [
    'Der Vorschlag passt nicht mehr zum aktuellen Stand. Es wurde nichts übernommen.',
    'The proposal no longer fits the current version. Nothing was applied.',
  ],
  ghStoppedExpired: ['Die Freigabe ist abgelaufen', 'The approval has expired'],
  ghStoppedExpiredHint: [
    'Sie gilt 24 Stunden. In dieser Zeit wurde die Änderung auf GitHub nicht fertig. Deine Website ist unverändert.',
    'It is valid for 24 hours. The change was not finished on GitHub in that time. Your website is unchanged.',
  ],
  ghStoppedClosed: [
    'Der Pull Request wurde auf GitHub geschlossen',
    'The pull request was closed on GitHub',
  ],
  ghStoppedClosedHint: [
    'Er wurde nicht zusammengeführt. Deine Website ist unverändert.',
    'It was not merged. Your website is unchanged.',
  ],
  ghStoppedOther: ['GitHub hat die Änderung abgelehnt', 'GitHub refused the change'],
  ghStoppedOtherHint: [
    'Deine Website ist unverändert. Du kannst die Änderung erneut freigeben.',
    'Your website is unchanged. You can approve the change again.',
  ],

  // Connect
  ghCard: ['Website-Änderungen', 'Website changes'],
  ghCardOff: ['Nur Anleitungen', 'Instructions only'],
  ghCardOffHint: ['Noch nicht mit GitHub verbunden', 'Not connected to GitHub yet'],
  ghCardConnect: ['Verbinden', 'Connect'],
  ghCardView: ['Ansehen', 'View'],
  ghConnectTitle: ['Änderungen direkt umsetzen', 'Apply changes directly'],
  ghMayRead: ['Dateien dieser Website lesen', 'Read files of this website'],
  ghMayPrepare: ['Änderungen vorbereiten', 'Prepare changes'],
  ghMayMerge: [
    'Änderungen zusammenführen, aber nur nach deiner Freigabe',
    'Merge changes, but only after your approval',
  ],
  ghSafe: [
    'Agenten bekommen keinen Zugang zu deinem GitHub-Konto.',
    'Agents get no access to your GitHub account.',
  ],
  ghConnect: ['Mit GitHub verbinden', 'Connect GitHub'],
  ghPickTitle: ['Welches Projekt gehört zu {domain}?', 'Which project belongs to {domain}?'],
  ghPickGone: [
    'Die Auswahl gilt nicht mehr. Verbinde dich erneut mit GitHub.',
    'This choice is no longer valid. Connect to GitHub again.',
  ],
  ghPickMissing: ['Projekt fehlt', 'Project is missing'],
  ghPickSave: ['Verbinden', 'Connect'],
  ghPickChange: ['Speichern', 'Save'],
  ghPickSearch: ['Projekt oder Konto suchen', 'Search project or account'],
  ghPickLoad: ['Projekte laden', 'Load projects'],
  ghPickLoadText: [
    'Melde dich bei GitHub an, dann erscheinen hier alle Projekte, die du dort verwaltest.',
    'Sign in to GitHub to see all the projects you manage there.',
  ],
  ghPickEmpty: ['Kein Projekt gefunden.', 'No project found.'],
  ghPickUsed: ['Gehört schon zu {domain}', 'Already belongs to {domain}'],
  ghPickLapse: [
    'Offene Freigaben dieser Website verfallen beim Speichern.',
    'Open approvals of this website expire when you save.',
  ],
  ghTaken: [
    'Dieses GitHub-Konto ist schon mit einer anderen Organisation verbunden',
    'This GitHub account is already connected to another organization',
  ],
  ghTakenHint: [
    'Entferne es dort zuerst. Danach kannst du es hier verbinden.',
    'Remove it there first. After that you can connect it here.',
  ],
  ghOfferText: [
    'Verbinde das GitHub-Projekt von {domain}, dann bereitet dein Team Änderungen dort vor und ändert nichts ohne deine Freigabe.',
    'Connect the GitHub project for {domain}. Your team then prepares changes there, and nothing changes without your approval.',
  ],
  ghOfferCustomer: ['Projekt gehört dem Kunden', 'The project belongs to the customer'],
  ghApproved: ['Was passiert nach deiner Freigabe?', 'What happens after your approval?'],
  ghApprovedShort: ['Nach deiner Freigabe', 'After your approval'],
  ghApprovedOff: ['Nur vorschlagen', 'Suggest only'],
  ghApprovedOffHint: [
    'Die Änderung liegt bei GitHub bereit. Live stellst du sie dort selbst.',
    'The change is ready on GitHub. You publish it there yourself.',
  ],
  ghApprovedOn: ['Direkt live stellen', 'Publish directly'],
  ghApprovedOnHint: [
    'Sobald alle Prüfungen bestanden sind, geht die Änderung online.',
    'The change goes live as soon as all checks have passed.',
  ],
  ghConnected: ['GitHub für {domain}', 'GitHub for {domain}'],
  ghAccount: ['GitHub-Konto', 'GitHub account'],
  ghChange: ['Ändern', 'Change'],
  ghProject: ['Projekt', 'Project'],
  ghKind: ['Bauart (Vorschlag)', 'Suggested project type'],
  ghUnknown: ['Unklar', 'Unknown'],
  ghHook: ['Zugriff sofort sperren', 'Revoke access immediately'],
  ghHookSet: ['Schlüssel gespeichert', 'Key saved'],
  ghHookSecret: ['Mindestens 32 Zeichen', 'At least 32 characters'],
  ghHookHelp: [
    'Trage bei GitHub und hier denselben Schlüssel ein. So erfährt Crawl Foundry sofort, wenn du den Zugriff entziehst.',
    'Use the same key here and on GitHub so Crawl Foundry knows as soon as you revoke access.',
  ],
  ghHookSave: ['Schlüssel speichern', 'Save key'],
  ghHookStop: ['Schlüssel entfernen', 'Remove key'],
  ghAccess: ['Zugriff', 'Access'],
  ghAccessOk: ['Geprüft: {time}', 'Checked: {time}'],
  ghAccessUnchecked: ['Noch nicht geprüft', 'Not checked yet'],
  ghCheckAccess: ['Zugriff prüfen', 'Check access'],
  ghSilent: ['GitHub antwortet nicht', 'GitHub does not answer'],
  ghSilentHint: [
    'Deine Verbindung bleibt bestehen. Solange wird nichts geändert.',
    'Your connection stays. Nothing is changed in the meantime.',
  ],
  ghStill: ['GitHub ist auf dem Server ausgeschaltet', 'GitHub is turned off on the server'],
  ghStillHint: [
    'Deine Verbindung bleibt gespeichert. Die Person, die diese Installation betreibt, schaltet GitHub wieder ein.',
    'Your connection stays saved. The person who runs this installation turns GitHub on again.',
  ],
  ghStillOwn: [
    'Deine Verbindung bleibt gespeichert. Schalte GitHub auf dem Server wieder ein, dann geht es weiter.',
    'Your connection stays saved. Turn GitHub on again on the server to continue.',
  ],
  ghStillGo: ['Einschalten', 'Turn on'],
  ghLost: ['Bitte neu verbinden', 'Please reconnect'],
  ghLostHint: [
    'Die Schlüssel für diese Verbindung fehlen, zum Beispiel nach einer Wiederherstellung. Bis du die Website neu verbindest, wird nichts geändert.',
    'The keys for this connection are missing, for example after a restore. Nothing is changed until you reconnect the website.',
  ],
  ghLostSetup: ['GitHub muss neu eingerichtet werden', 'GitHub must be set up again'],
  ghLostSetupHint: [
    'Die Schlüssel für GitHub fehlen, zum Beispiel nach einer Wiederherstellung. Zuerst richtet die Person, die diese Installation betreibt, GitHub neu ein. Danach verbindest du jede Website neu.',
    'The keys for GitHub are missing, for example after a restore. First the person who runs this installation sets up GitHub again. Then you reconnect each website.',
  ],
  ghLostSetupOwn: [
    'Die Schlüssel für GitHub fehlen, zum Beispiel nach einer Wiederherstellung. Richte GitHub zuerst neu ein. Danach verbindest du jede Website neu.',
    'The keys for GitHub are missing, for example after a restore. Set up GitHub again first. Then reconnect each website.',
  ],
  ghLostSetupGo: ['Neu einrichten', 'Set up again'],
  ghSilentTask: [
    'Prüfe den Stand gleich noch einmal. Nichts wird doppelt gesendet.',
    'Check the status again in a moment. Nothing is sent twice.',
  ],
  ghDisconnect: ['Trennen', 'Disconnect'],
  ghDisconnectTitle: ['{domain} von GitHub trennen?', 'Disconnect {domain} from GitHub?'],
  ghDisconnectText: [
    'Offene Freigaben dieser Website verfallen. Agenten schreiben danach nur noch Anleitungen. Das GitHub-Konto bleibt für andere Websites verbunden.',
    'Open approvals of this website expire. Agents then only write instructions. The GitHub account stays connected for other websites.',
  ],
  ghSetupWhere: ['Wo legst du die App an?', 'Where will you create the app?'],
  ghSetupMine: ['In meinem Konto', 'In my account'],
  ghSetupOrg: ['In einer Organisation', 'In an organization'],
  ghSetupName: ['Name der Organisation bei GitHub', 'Name of the organization on GitHub'],
  ghSetupGo: ['Weiter zu GitHub', 'Continue to GitHub'],
  ghOffOwn: [
    'Schalte GitHub auf dem Server ein. Danach kannst du Konten verbinden.',
    'Turn on GitHub on the server. After that you can connect accounts.',
  ],
  ghWaitTitle: ['GitHub ist noch nicht eingerichtet', 'GitHub is not set up yet'],
  ghWaitText: [
    'Die Person, die diese Installation betreibt, richtet GitHub einmalig ein. Danach kannst du deine Website verbinden.',
    'The person who runs this installation sets up GitHub once. After that you can connect your website.',
  ],
  ghWaitOff: [
    'Die Person, die diese Installation betreibt, schaltet GitHub ein. Danach kannst du deine Website verbinden.',
    'The person who runs this installation turns GitHub on. After that you can connect your website.',
  ],
  ghFailed: ['Die Verbindung mit GitHub ist nicht zustande gekommen', 'The connection to GitHub failed'],
  ghLinked: ['GitHub-Konto verbunden', 'GitHub account connected'],
  ghAppReady: [
    'Die App ist angelegt. Verbinde dein Konto in den GitHub-Einstellungen.',
    'App created. Connect your account in GitHub settings.',
  ],
  ghCancelled: [
    'Du hast die Freigabe abgebrochen. Starte die Verbindung erneut, wenn du bereit bist.',
    'You cancelled access. Start again when you’re ready.',
  ],
  ghNoAccess: [
    'GitHub hat kein passendes Projekt bestätigt. Wähle ein Projekt, das du verwaltest.',
    'GitHub confirmed no matching project. Choose a project you manage.',
  ],
  ghRequested: ['Anfrage bei GitHub gesendet', 'Request sent on GitHub'],
  ghRequestedHint: [
    'Ein Verwalter der GitHub-Organisation muss noch zustimmen. Füge das Konto danach hier hinzu.',
    'An owner of the GitHub organization still has to approve it. Then add the account here.',
  ],
  ghSaved: ['Auswahl bei GitHub gespeichert', 'Selection saved on GitHub'],
  ghSavedHint: [
    'Wähle „Projekt fehlt“ in der Projektliste und melde dich erneut bei GitHub an.',
    'Choose “Project is missing” in the project list and sign in to GitHub again.',
  ],
  ghFailedHint: [
    'Die Freigabe ließ sich nicht bestätigen. Starte die Verbindung im selben Browser erneut.',
    'We couldn’t verify access. Try connecting again in the same browser.',
  ],

  // Accounts of an organization
  gkSection: ['GitHub', 'GitHub'],
  gkAccounts: ['GitHub-Konten', 'GitHub accounts'],
  gkAdd: ['Konto hinzufügen', 'Add account'],
  gkNone: ['Noch kein GitHub-Konto verbunden', 'No GitHub account connected yet'],
  gkNoneHint: [
    'Du kannst eigene Konten und Konten deiner Kunden verbinden.',
    'You can connect your own accounts and accounts of your customers.',
  ],
  gkUsedBy: ['Für {sites}', 'For {sites}'],
  gkUnused: ['Noch von keiner Website benutzt', 'Not used by any website yet'],
  gkUnnamed: ['Konto {id}', 'Account {id}'],
  gkGone: ['Der Zugriff wurde bei GitHub beendet.', 'Access was ended on GitHub.'],
  gkLost: [
    'Die Schlüssel für dieses Konto fehlen. Verbinde es neu.',
    'The keys for this account are missing. Reconnect it.',
  ],
  gkEnding: [
    'Hier entfernt. GitHub hat das noch nicht bestätigt.',
    'Removed here. GitHub has not confirmed it yet.',
  ],
  gkAtGithub: ['Bei GitHub ändern', 'Change on GitHub'],
  gkRetry: ['Erneut versuchen', 'Try again'],
  gkReconnect: ['Neu verbinden', 'Reconnect'],
  gkProjects: ['Projekte bei GitHub ändern', 'Change projects on GitHub'],
  gkActions: ['Aktionen für {name}', 'Actions for {name}'],
  gkWaiting: ['Wartet auf den Kunden', 'Waiting for the customer'],
  gkWaitingHint: ['Link für {domain}, gilt bis {date}', 'Link for {domain}, valid until {date}'],
  gkNewLink: ['Neuen Link erstellen', 'Create new link'],
  gkWithdraw: ['Link zurückziehen', 'Withdraw link'],
  gkSites: ['Projekt je Website', 'Project per website'],
  gkSiteMerge: [
    '{repo} aus {account}, geht nach Freigabe live',
    '{repo} from {account}, goes live after approval',
  ],
  gkSitePull: ['{repo} aus {account}, nur Vorschläge', '{repo} from {account}, suggestions only'],
  gkSiteOff: ['Nur Anleitungen', 'Instructions only'],

  // The key for a protected preview
  gkGuarded: [
    'Vorschau ist geschützt, deshalb geht noch nichts live',
    'The preview is protected, so nothing goes live yet',
  ],
  gkKeyBad: [
    'Vercel lehnt den gespeicherten Schlüssel ab, deshalb geht noch nichts live',
    'Vercel refuses the saved key, so nothing goes live yet',
  ],
  gkKeyOk: ['Schlüssel der Vorschau geprüft: {time}', 'Preview key checked: {time}'],
  gkKeyWaits: [
    'Schlüssel gespeichert, wird an der nächsten Vorschau geprüft',
    'Key saved, will be checked on the next preview',
  ],
  gkKeyEnter: ['Schlüssel eintragen', 'Enter key'],
  gkKeyReplace: ['Schlüssel ersetzen', 'Replace key'],
  gkKeyRemove: ['Schlüssel entfernen', 'Remove key'],
  gkProjectChange: ['Projekt ändern', 'Change project'],
  gkKeyTitle: ['Vorschau von {domain} freischalten', 'Unlock the preview of {domain}'],
  gkKeyTitleNew: ['Schlüssel für {domain} ersetzen', 'Replace the key for {domain}'],
  gkKeyWhy: [
    'Crawl Foundry kann die Vorschau nicht prüfen. Deshalb geht noch nichts live.',
    'Crawl Foundry cannot check the preview. That is why nothing goes live yet.',
  ],
  gkKeyNow: [
    'Der neue Schlüssel gilt sofort nach dem Speichern.',
    'The new key applies as soon as you save it.',
  ],
  gkKeyLabel: ['Schlüssel von Vercel', 'Key from Vercel'],
  gkKeyLabelNew: ['Neuer Schlüssel von Vercel', 'New key from Vercel'],
  gkKeyHidden: [
    'Nach dem Speichern wird er nie wieder angezeigt, auch dir nicht.',
    'After saving it is never shown again, not even to you.',
  ],
  gkKeySave: ['Speichern', 'Save'],
  gkKeyChecking: ['Wird geprüft', 'Checking'],
  gkKeyRefused: [
    'Vercel hat diesen Schlüssel abgelehnt. Kopiere ihn bitte noch einmal aus dem richtigen Projekt.',
    'Vercel refused this key. Please copy it again from the right project.',
  ],
  gkKeyRemoveTitle: ['Schlüssel für {domain} entfernen?', 'Remove the key for {domain}?'],
  gkKeyRemoveText: [
    'Ist die Vorschau weiter geschützt, warten Änderungen an {domain} danach bei GitHub, statt live zu gehen.',
    'If the preview is still protected, changes to {domain} then wait on GitHub instead of going live.',
  ],
  gkKeyRemoveGo: ['Entfernen', 'Remove'],
  // The way at Vercel. When Vercel moves things around, change only these texts,
  // the order in vercelSteps and the address in vercelSettings below.
  gkVercelWay: ['So findest du den Schlüssel bei Vercel', 'How to find the key at Vercel'],
  gkVercelProject: ['Projekt von {domain} öffnen', 'Open the project of {domain}'],
  gkVercelSettings: ['Settings', 'Settings'],
  gkVercelProtection: ['Deployment Protection', 'Deployment Protection'],
  gkVercelBypass: ['Protection Bypass for Automation', 'Protection Bypass for Automation'],
  gkVercelOpen: ['Bei Vercel öffnen', 'Open at Vercel'],

  // Another account
  gkWho: ['Wer kann das Projekt freigeben?', 'Who can share the project?'],
  gkMe: ['Ich selbst', 'I can'],
  gkMeHint: [
    'Du meldest dich bei GitHub an und wählst dort das Konto und die Projekte.',
    'You sign in to GitHub and choose the account and the projects there.',
  ],
  gkCustomer: ['Mein Kunde', 'My customer'],
  gkCustomerHint: [
    'Du schickst einen Link. Dein Kunde braucht nur sein GitHub-Konto.',
    'You send a link. Your customer only needs a GitHub account.',
  ],
  gkFor: ['Für welche Website?', 'For which website?'],
  gkCreateLink: ['Link erstellen', 'Create link'],
  gkLinkTitle: ['Link für {domain}', 'Link for {domain}'],
  gkLinkText: [
    'Schick diesen Link an die Person, die das GitHub-Konto deines Kunden verwaltet.',
    'Send this link to the person who manages the GitHub account of your customer.',
  ],
  gkLinkNote: [
    'Der Link gilt sieben Tage und nur einmal. Er wird nur jetzt angezeigt. Was dein Kunde freigibt, erscheint danach in deiner Auswahl.',
    'The link works once and expires after seven days. It is shown only now. What your customer shares then appears in your project list.',
  ],
  gkCopy: ['Link kopieren', 'Copy link'],
  gkCopied: ['Kopiert', 'Copied'],
  gkDone: ['Fertig', 'Done'],

  // Remove an account
  gkRemove: ['Konto entfernen', 'Remove account'],
  gkRemoveTitle: ['GitHub-Konto {name} entfernen?', 'Remove GitHub account {name}?'],
  gkAffected: [
    '{n, plural, one {Eine Website ist betroffen} other {# Websites sind betroffen}}',
    '{n, plural, one {One website is affected} other {# websites are affected}}',
  ],
  gkAffectedOpen: [
    '{n, plural, =0 {keine offenen Freigaben} one {eine offene Freigabe verfällt} other {# offene Freigaben verfallen}}',
    '{n, plural, =0 {no open approvals} one {one open approval expires} other {# open approvals expire}}',
  ],
  gkAffectedProject: ['Projekt {repo}', 'Project {repo}'],
  gkRemoveText: [
    'Agenten schreiben dort danach nur noch Anleitungen. Die Websites bleiben, wie sie sind.',
    'Agents then only write instructions there. The websites stay as they are.',
  ],
  gkRemoveFree: ['Keine Website benutzt dieses Konto.', 'No website uses this account.'],
  gkRemoveGithub: [
    'Crawl Foundry verliert den Zugriff auch bei GitHub.',
    'Crawl Foundry also loses its access on GitHub.',
  ],

  // The page of the customer
  gkGuestTitle: [
    '{organization} möchte an {domain} arbeiten',
    '{organization} wants to work on {domain}',
  ],
  gkGuestText: [
    'Gib dafür das GitHub-Projekt dieser Website frei. {organization} darf dann:',
    'To allow this, share the GitHub project of this website. {organization} can then:',
  ],
  gkGuestRead: ['Dateien der ausgewählten Projekte lesen', 'Read files of the selected projects'],
  gkGuestMerge: [
    'Änderungen live stellen, aber erst nach eigener Prüfung',
    'Publish changes, but only after reviewing them',
  ],
  gkGuestNote: [
    'Wenn du bei GitHub alle Projekte freigibst, wählst du danach hier das Projekt aus. Bei GitHub kannst du die Freigabe jederzeit beenden. Du brauchst kein Konto bei Crawl Foundry.',
    'If you share all projects on GitHub, you then choose the project here. You can revoke access on GitHub at any time. You do not need a Crawl Foundry account.',
  ],
  gkGuestShared: ['Freigabe erteilt', 'Access granted'],
  gkGuestSharedText: [
    'Die Freigabe über {account} für {domain} ist erteilt. Du musst nichts weiter tun und kannst dieses Fenster schließen.',
    'Access through {account} is now granted for {domain}. There is nothing else to do. You can close this window.',
  ],
  gkGuestConfirm: ['Projekt freigeben', 'Share project'],
  gkGuestEmpty: ['Es fehlt noch ein Projekt', 'A project is still missing'],
  gkGuestEmptyText: [
    'GitHub hat kein Projekt gemeldet, das du verwaltest. Wähle dort das Projekt von {domain} aus oder melde dich mit dem Konto an, dem es gehört.',
    'GitHub did not report any project that you manage. Choose the project of {domain} there or sign in with the account that owns it.',
  ],
  gkGuestTaken: ['Dieses GitHub-Konto ist schon vergeben', 'This GitHub account is already in use'],
  gkGuestTakenText: [
    'Es ist bei Crawl Foundry schon mit einer anderen Organisation verbunden. Sag {organization} Bescheid.',
    'It is already connected to another organization on Crawl Foundry. Let {organization} know.',
  ],
  gkGuestSaved: ['Du kannst dieses Fenster schließen.', 'You can close this window.'],
  gkGuestGone: ['Dieser Link gilt nicht mehr', 'This link is no longer valid'],
  gkGuestGoneText: [
    'Bitte die Person, die ihn dir geschickt hat, um einen neuen Link.',
    'Ask the person who sent it to you for a new link.',
  ],
} as const satisfies Record<string, readonly [string, string]>

export const vercelSteps = [
  'gkVercelProject',
  'gkVercelSettings',
  'gkVercelProtection',
  'gkVercelBypass',
] as const satisfies readonly (keyof typeof repositoryMessages)[]
// Vercel lets the person choose the team and the project and then opens the page.
export const vercelSettings =
  'https://vercel.com/d?to=%2F%5Bteam%5D%2F%5Bproject%5D%2Fsettings%2Fdeployment-protection&title=Deployment+Protection'
