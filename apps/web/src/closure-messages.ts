export const closureMessages = {
  arcTitle: ['Archivieren und löschen', 'Archive and delete'],
  arcPlaces: ['Archiv und Papierkorb', 'Archive and trash'],
  arcArchive: ['Archiv', 'Archive'],
  arcTrash: ['Papierkorb', 'Trash'],
  arcDo: ['Archivieren', 'Archive'],
  arcDelete: ['Löschen', 'Delete'],
  arcRestore: ['Zurückholen', 'Restore'],
  arcErase: ['Jetzt endgültig löschen', 'Delete for good now'],
  arcEraseButton: ['Endgültig löschen', 'Delete for good'],
  arcToTrash: ['In den Papierkorb', 'Move to trash'],
  arcUndo: ['Rückgängig', 'Undo'],
  arcOpenArchive: ['Archiv öffnen', 'Open archive'],
  arcOpenTrash: ['Papierkorb öffnen', 'Open trash'],
  arcSeeArchive: ['Archiv ansehen', 'View archive'],
  arcSeePlaces: ['Archiv und Papierkorb ansehen', 'View archive and trash'],

  arcCardArchive: [
    '{kind, select, site {Website} customer {Kunde} other {Organisation}} archivieren',
    'Archive {kind, select, site {website} customer {client} other {organization}}',
  ],
  arcCardArchiveText: [
    'Hält alle Abrufe und Kosten an. Alles bleibt lesbar und lässt sich jederzeit zurückholen.',
    'Stops all requests and costs. Everything stays readable and can be restored at any time.',
  ],
  arcCardDelete: [
    '{kind, select, site {Website} customer {Kunde} other {Organisation}} löschen',
    'Delete {kind, select, site {website} customer {client} other {organization}}',
  ],
  arcCardDeleteText: [
    'Kommt in den Papierkorb und lässt sich von dort zurückholen.',
    'Goes to the trash and can be restored from there.',
  ],
  arcCardDeleteAll: [
    'Mit allen Kunden und Websites. Kommt in den Papierkorb und lässt sich von dort zurückholen.',
    'With all clients and websites. Goes to the trash and can be restored from there.',
  ],
  arcCardDeleteAsk: [
    'Das können Inhaber und Admins der Organisation.',
    'Owners and admins of the organization can do this.',
  ],

  arcArchiveAsk: ['{name} archivieren?', 'Archive {name}?'],
  arcDeleteAsk: ['{name} löschen?', 'Delete {name}?'],
  arcRestoreAsk: ['{name} zurückholen?', 'Restore {name}?'],
  arcEraseAsk: ['{name} jetzt endgültig löschen?', 'Delete {name} for good now?'],
  arcArchiveSites: [
    'Alles bleibt lesbar, es entstehen keine neuen Kosten. Du findest {name} danach in den Einstellungen unter „Archiv“ und kannst alles jederzeit zurückholen.',
    'Everything stays readable and no new costs arise. You will find {name} in the settings under “Archive” and can restore everything at any time.',
  ],
  arcArchiveClient: [
    '{name} verschwindet aus den Listen. Du findest den Kunden danach in den Einstellungen unter „Archiv“ und kannst ihn jederzeit zurückholen.',
    '{name} leaves the lists. You will find the client in the settings under “Archive” and can restore it at any time.',
  ],
  arcArchiveOrg: [
    'Alle Websites und Kunden werden mit archiviert. Das Team kann weiter alles lesen, es entstehen keine neuen Kosten.',
    'All websites and clients are archived with it. The team can still read everything and no new costs arise.',
  ],
  arcDeleteText: [
    '{name} kommt 30 Tage in den Papierkorb und wird am {date} endgültig gelöscht. Bis dahin kannst du alles zurückholen.',
    '{name} goes to the trash for 30 days and is deleted for good on {date}. Until then you can restore everything.',
  ],
  arcDeleteKept: [
    '{name} kommt in den Papierkorb. Endgültig gelöscht wird dort vorerst nichts, du kannst alles zurückholen.',
    '{name} goes to the trash. Nothing there is deleted for good for now, you can restore everything.',
  ],
  arcEraseText: [
    'Das lässt sich nicht rückgängig machen. Ohne diesen Schritt wird {name} am {date} von allein gelöscht.',
    'This cannot be undone. Without this step {name} is deleted on {date} by itself.',
  ],
  arcRestoreText: ['{name} mit allen Daten wieder nutzen.', 'Use {name} with all its data again.'],
  arcRestoreSites: [
    '{name} und {count, plural, one {eine Website} other {# Websites}} mit allen Daten wieder nutzen.',
    'Use {name} and {count, plural, one {one website} other {# websites}} with all data again.',
  ],
  arcRestorePaused: [
    'Zeitpläne und Agenten bleiben pausiert, weil sie Geld kosten können. Du startest sie selbst.',
    'Schedules and agents stay paused because they can cost money. You start them yourself.',
  ],
  arcRestoreLinks: [
    'Freigabelinks und MCP-Zugänge richtest du neu ein.',
    'Set up share links and MCP access again.',
  ],

  arcWithSites: [
    '{count, plural, one {Mit der Website} other {Mit # Websites}}',
    '{count, plural, one {With the website} other {With # websites}}',
  ],
  arcWithArchive: [
    '{names} {count, plural, one {wird} other {werden}} mit archiviert.',
    '{names} {count, plural, one {is} other {are}} archived too.',
  ],
  arcWithDelete: [
    '{names} {count, plural, one {wird} other {werden}} mit gelöscht.',
    '{names} {count, plural, one {is} other {are}} deleted too.',
  ],
  arcMore: ['{names} und {count} weitere', '{names} and {count} more'],
  arcOnlyClient: ['Nur den Kunden', 'Only the client'],
  arcOnlyClientText: [
    '{count, plural, one {Die Website bleibt} other {Die Websites bleiben}} aktiv, ohne Kunden.',
    '{count, plural, one {The website stays} other {The websites stay}} active, without a client.',
  ],

  arcStops: ['Hält sofort an', 'Stops at once'],
  arcStopSchedules: [
    '{count, plural, one {# Zeitplan} other {# Zeitpläne}}',
    '{count, plural, one {# schedule} other {# schedules}}',
  ],
  arcStopAgents: [
    '{count, plural, one {# Agent} other {# Agenten}}',
    '{count, plural, one {# agent} other {# agents}}',
  ],
  arcStopLinks: [
    '{count, plural, one {# Freigabelink} other {# Freigabelinks}}',
    '{count, plural, one {# share link} other {# share links}}',
  ],
  arcLost: ['Geht verloren', 'Will be lost'],
  arcAway: ['Ist dann nicht mehr erreichbar', 'No longer available then'],
  arcLostSites: ['Websites', 'Websites'],
  arcLostClients: ['Kunden', 'Clients'],
  arcLostTeam: ['Zugang für das Team', 'Access for the team'],
  arcLostAccess: ['Zugriffe über den Kunden', 'Access through the client'],
  arcPeople: [
    '{count, plural, one {# Person} other {# Personen}}',
    '{count, plural, one {# person} other {# people}}',
  ],
  arcLostAudits: ['Site Audits', 'Site audits'],
  arcAuditPages: ['{audits}, mit {pages} Seiten', '{audits}, with {pages} pages'],
  arcLostKeywords: ['Keywords mit allen Positionen', 'Keywords with all positions'],
  arcLostReports: ['Berichte', 'Reports'],
  arcLostTasks: ['Aufgaben', 'Tasks'],
  arcLostDocuments: ['Inhalte und Analysen', 'Content and analyses'],
  arcLostGift: ['Geschenktes Guthaben', 'Gifted balance'],
  arcSent: [
    '{count, plural, one {# Kauf ist} other {# Käufe sind}} schon beim Anbieter',
    '{count, plural, one {# purchase is} other {# purchases are}} already with the supplier',
  ],
  arcSentText: [
    'Dafür werden noch höchstens {amount} abgerechnet. Neue Käufe starten nicht mehr.',
    'At most {amount} is still charged for this. No new purchases start.',
  ],
  arcPaid: ['{amount} gekauftes Guthaben', '{amount} of purchased balance'],
  arcPaidDelete: [
    'Endgültig gelöscht wird erst, wenn das Guthaben erstattet ist oder der Betreiber die Löschung freigibt.',
    'The final deletion waits until the balance is refunded or the operator approves the deletion.',
  ],
  arcPaidTrash: [
    'Der Betreiber sieht den Betrag und kann ihn erstatten. Bis dahin bleibt er erhalten.',
    'The operator sees the amount and can refund it. Until then it is kept.',
  ],
  arcPaidKeep: [
    'Es bleibt erhalten. Nach dem Zurückholen kannst du es weiter nutzen.',
    'It is kept. You can use it again after restoring.',
  ],
  arcTransfer: ['Eine Übertragung ist offen', 'A transfer is open'],
  arcTransferText: [
    '{domain} ist {name} angeboten. Zieh das Angebot zuerst zurück.',
    '{domain} is offered to {name}. Withdraw the offer first.',
  ],
  arcTransferAsk: [
    'Der Inhaber muss das Angebot zuerst zurückziehen.',
    'The owner has to withdraw the offer first.',
  ],
  arcWithdraw: ['Zurückziehen', 'Withdraw'],
  arcTypeDomain: ['Gib zur Bestätigung die Domain {name} ein.', 'Enter the domain {name} to confirm.'],
  arcTypeName: ['Gib zur Bestätigung den Namen {name} ein.', 'Enter the name {name} to confirm.'],
  arcTypeEmail: [
    'Gib zur Bestätigung deine E-Mail-Adresse {name} ein.',
    'Enter your email address {name} to confirm.',
  ],
  arcConfirm: ['Bestätigung', 'Confirmation'],
  arcOwnPassword: ['Dein Passwort', 'Your password'],
  arcStays: ['Was bleibt', 'What stays'],
  arcStaysText: [
    'Buchungen und Rechnungen bleiben so lange, wie das Gesetz es verlangt, ohne Domain und Inhalte. Sicherungen enthalten die Daten noch, bis sie ablaufen.',
    'Bookings and invoices stay as long as the law requires, without domain and content. Backups still contain the data until they expire.',
  ],
  arcStaysOrg: [
    'Rechnungen und Buchungen bleiben so lange, wie das Gesetz es verlangt. Du kommst danach nicht mehr an sie heran. Lade deine Rechnungen vorher unter „Guthaben“ herunter.',
    'Invoices and bookings stay as long as the law requires. You can no longer open them afterwards. Download your invoices under “Balance” first.',
  ],

  arcInvoices: ['Deine Rechnungen', 'Your invoices'],
  arcInvoicesText: [
    'Im Papierkorb kommst du nicht an sie heran. Lade sie vorher unter „Guthaben“ herunter.',
    'You cannot open them while the organization is in the trash. Download them under “Balance” first.',
  ],

  arcDoneArchive: ['{name} ist archiviert.', '{name} is archived.'],
  arcDoneDelete: [
    '{name} liegt im Papierkorb und wird am {date} endgültig gelöscht.',
    '{name} is in the trash and will be deleted for good on {date}.',
  ],
  arcDoneTrash: ['{name} liegt im Papierkorb.', '{name} is in the trash.'],
  arcDoneRestore: [
    '{name} ist wieder da. Zeitpläne und Agenten bleiben pausiert, bis du sie startest.',
    '{name} is back. Schedules and agents stay paused until you start them.',
  ],
  arcDonePurge: ['{name} wird jetzt endgültig gelöscht.', '{name} is now being deleted for good.'],
  arcWrongConfirm: ['Die Bestätigung stimmt nicht.', 'The confirmation does not match.'],
  arcWrongPassword: ['Das Passwort stimmt nicht.', 'The password is wrong.'],
  arcIssueSites: [
    'Der Kunde hat noch Websites. Wähle, was mit ihnen passieren soll.',
    'The client still has websites. Choose what happens to them.',
  ],
  arcIssueClosed: [
    'Das gehört zu etwas Größerem, das archiviert oder gelöscht ist. Hol zuerst den Kunden oder die Organisation zurück.',
    'This belongs to something larger that is archived or deleted. Restore the client or the organization first.',
  ],

  arcArchiveInfo: [
    'Archiviertes bleibt so lange hier, wie du willst. Alles ist lesbar, es läuft nichts mehr und kostet nichts.',
    'Archived items stay here as long as you like. Everything is readable, nothing runs and nothing costs money.',
  ],
  arcTrashInfo: [
    'Gelöschtes liegt hier. Es läuft nichts mehr und du kannst alles zurückholen.',
    'Deleted items stay here. Nothing runs any more and you can restore everything.',
  ],
  arcArchiveEmpty: ['Nichts archiviert', 'Nothing archived'],
  arcArchiveEmptyText: [
    'Archivierte Websites und Kunden bleiben hier lesbar und kosten nichts.',
    'Archived websites and clients stay readable here and cost nothing.',
  ],
  arcTrashEmpty: ['Der Papierkorb ist leer', 'The trash is empty'],
  arcTrashEmptyText: [
    'Gelöschtes liegt hier und lässt sich zurückholen.',
    'Deleted items stay here and can be restored.',
  ],
  arcView: ['Ansicht', 'View'],
  arcName: ['Name', 'Name'],
  arcKind: ['Art', 'Type'],
  arcKindName: [
    '{kind, select, site {Website} customer {Kunde} other {Organisation}}',
    '{kind, select, site {Website} customer {Client} other {Organization}}',
  ],
  arcArchivedAt: ['Archiviert am', 'Archived on'],
  arcDeletedAt: ['Gelöscht am', 'Deleted on'],
  arcDueAt: ['Endgültig weg am', 'Gone for good on'],
  arcDueShort: ['Endgültig weg am {date}', 'Gone for good on {date}'],
  arcDaysLeft: [
    '{count, plural, =0 {heute} one {noch # Tag} other {noch # Tage}}',
    '{count, plural, =0 {today} one {# day left} other {# days left}}',
  ],
  arcTogether: ['zusammen mit {name}', 'together with {name}'],
  arcSitesWith: [
    'mit {count, plural, one {# Website} other {# Websites}}',
    'with {count, plural, one {# website} other {# websites}}',
  ],
  arcErasing: ['Wird gerade gelöscht', 'Being deleted'],
  arcActions: ['Aktionen', 'Actions'],
  arcActionsFor: ['Aktionen für {name}', 'Actions for {name}'],
  arcWaits: [
    '{reason, select, transfer {Wartet auf eine offene Übertragung} jobs {Wartet auf laufende Aufträge} purchases {Wartet auf offene Käufe} payment {Wartet auf eine offene Zahlung} balance {Wartet auf die Erstattung des Guthabens} invoice {Wartet auf eine Rechnung} other {Wartet auf den Betreiber}}',
    '{reason, select, transfer {Waiting for an open transfer} jobs {Waiting for running jobs} purchases {Waiting for open purchases} payment {Waiting for an open payment} balance {Waiting for the balance refund} invoice {Waiting for an invoice} other {Waiting for the operator}}',
  ],

  arcSince: ['Archiviert seit {date}', 'Archived since {date}'],
  arcIsArchived: ['Archiviert', 'Archived'],
  arcReadOnly: [
    'Du kannst alles lesen. Es laufen keine Abrufe und es entstehen keine neuen Kosten.',
    'You can read everything. No requests run and no new costs arise.',
  ],
  arcReadOnlyTeam: [
    'Das Team kann alles lesen. Es laufen keine Abrufe und es entstehen keine neuen Kosten.',
    'The team can read everything. No requests run and no new costs arise.',
  ],
  arcNoActive: ['Keine aktive Website', 'No active website'],
  arcInArchive: ['{name} liegt im Archiv', '{name} is in the archive'],
  arcInTrash: ['{name} liegt im Papierkorb', '{name} is in the trash'],
  arcHitArchive: [
    'Alles bleibt lesbar, es entstehen keine Kosten.',
    'Everything stays readable and nothing costs money.',
  ],
  arcHitTrash: ['Am {date} wird alles endgültig gelöscht.', 'Everything is deleted for good on {date}.'],
  arcHitKept: ['Du kannst alles zurückholen.', 'You can restore everything.'],
  arcAddHint: [
    'Hol sie zurück, dann sind alle bisherigen Daten wieder da.',
    'Restore it and all previous data is back.',
  ],

  arcAccount: ['Eigenes Konto löschen', 'Delete your account'],
  arcAccountText: [
    'Du verlierst den Zugang zu allen Organisationen. Wenn du dich wieder anmeldest, kannst du es behalten.',
    'You lose access to all organizations. When you sign in again you can keep it.',
  ],
  arcAccountButton: ['Konto löschen', 'Delete account'],
  arcAccountAsk: ['Eigenes Konto löschen?', 'Delete your account?'],
  arcAccountIntro: [
    'Du wirst überall abgemeldet. Bis zum {date} kannst du dich anmelden und das Konto behalten. Danach ist es endgültig gelöscht.',
    'You are signed out everywhere. Until {date} you can sign in and keep the account. Afterwards it is deleted for good.',
  ],
  arcAccountKept: [
    'Du wirst überall abgemeldet und dein Konto ist gesperrt. Endgültig gelöscht wird vorerst nichts. Wenn du dich wieder anmeldest, kannst du es behalten.',
    'You are signed out everywhere and your account is locked. Nothing is deleted for good for now. When you sign in again you can keep it.',
  ],
  arcSoleOwner: ['{name} hat dich als Inhaber', 'You own {name}'],
  arcOwnerPlan: ['Was soll mit {name} passieren?', 'What should happen to {name}?'],
  arcChoose: ['Bitte wählen', 'Please choose'],
  arcHandTo: ['An {name} übergeben', 'Hand over to {name}'],
  arcDeleteToo: ['Mit löschen', 'Delete as well'],
  arcHandText: [
    'Die Übergabe gilt sofort. Websites, Team und Guthaben bleiben unverändert.',
    'The handover applies at once. Websites, team and balance stay unchanged.',
  ],
  arcDeleteTooText: [
    'Alle Websites und Kunden kommen in den Papierkorb und das Team verliert den Zugang. Du kannst die Organisation zurückholen, wenn du dein Konto behältst.',
    'All websites and clients go to the trash and the team loses access. You can restore the organization if you keep your account.',
  ],
  arcAlso: ['Außerdem', 'In addition'],
  arcMembership: ['deine Mitgliedschaft endet', 'your membership ends'],
  arcOwnWork: ['Deine Notizen und Aufträge', 'Your notes and jobs'],
  arcOwnWorkText: ['bleiben dort ohne deinen Namen', 'stay there without your name'],
  arcOperator: [
    'Du betreibst diese Installation. Dein Konto lässt sich deshalb nicht löschen.',
    'You operate this installation, so your account cannot be deleted.',
  ],
  arcStillOwner: [
    'Du bist noch Inhaber einer Organisation. Wähle, was mit ihr passieren soll.',
    'You still own an organization. Choose what happens to it.',
  ],
  arcAccountPart: [
    '{name} ist erledigt, dein Konto besteht aber noch. Versuche es noch einmal.',
    '{name} is done, but your account still exists. Try again.',
  ],
  arcClosing: ['Dein Konto wird am {date} gelöscht', 'Your account will be deleted on {date}'],
  arcClosed: ['Dein Konto ist zum Löschen vorgemerkt', 'Your account is marked for deletion'],
  arcClosingText: [
    '{name}, behalte dein Konto, und du arbeitest dort weiter, wo du Zugang hast.',
    '{name}, keep your account and continue wherever you have access.',
  ],
  arcKeep: ['Konto behalten', 'Keep account'],
  arcOrgTrash: ['Organisationen im Papierkorb', 'Organizations in the trash'],
  arcOrgDue: ['Wird am {date} endgültig gelöscht', 'Deleted for good on {date}'],

  arcOrgSince: ['Im Papierkorb seit {date}', 'In the trash since {date}'],

  arcHeld: ['Löschungen mit Guthaben', 'Deletions with a balance'],
  arcHeldText: [
    'Diese Organisationen haben noch gekauftes Guthaben. Erstatte es oder gib die Löschung frei.',
    'These organizations still have purchased balance. Refund it or approve the deletion.',
  ],
  arcHeldOpen: [
    'Diese gelöschten Organisationen haben noch gekauftes Guthaben. Du kannst es erstatten.',
    'These deleted organizations still have purchased balance. You can refund it.',
  ],
  arcHeldAmount: ['Gekauftes Guthaben', 'Purchased balance'],
  arcHeldDue: ['Löschung ab', 'Deletion from'],
  arcRelease: ['Löschung freigeben', 'Approve deletion'],
  arcReleased: ['Freigegeben', 'Approved'],
  arcReleaseAsk: ['Löschung von {name} freigeben?', 'Approve the deletion of {name}?'],
  arcReleaseText: [
    '{amount} gekauftes Guthaben verfallen ohne Erstattung. Ändert sich der Betrag vorher, gilt die Freigabe nicht mehr.',
    '{amount} of purchased balance expires without a refund. If the amount changes before that, the approval no longer applies.',
  ],
  arcReason: ['Begründung', 'Reason'],

  arcEventArchiveSite: ['Website archiviert', 'Website archived'],
  arcEventDeleteSite: ['Website in den Papierkorb gelegt', 'Website moved to trash'],
  arcEventRestoreSite: ['Website zurückgeholt', 'Website restored'],
  arcEventPurgeSite: ['Website endgültig gelöscht', 'Website deleted for good'],
  arcEventArchiveClient: ['Kunde archiviert', 'Client archived'],
  arcEventDeleteClient: ['Kunde in den Papierkorb gelegt', 'Client moved to trash'],
  arcEventRestoreClient: ['Kunde zurückgeholt', 'Client restored'],
  arcEventPurgeClient: ['Kunde endgültig gelöscht', 'Client deleted for good'],
  arcEventArchiveOrg: ['Organisation archiviert', 'Organization archived'],
  arcEventDeleteOrg: ['Organisation in den Papierkorb gelegt', 'Organization moved to trash'],
  arcEventRestoreOrg: ['Organisation zurückgeholt', 'Organization restored'],
  arcEventPurgeOrg: ['Organisation endgültig gelöscht', 'Organization deleted for good'],
} as const satisfies Record<string, readonly [string, string]>
