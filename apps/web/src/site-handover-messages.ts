// Handing a website over to another organization, both sides.
export const siteHandoverMessages = {
  hoTitle: ['{domain} übergeben', 'Hand over {domain}'],
  hoTakeTitle: ['{domain} übernehmen', 'Take over {domain}'],
  hoStepCheck: ['Prüfen', 'Review'],
  hoStepCode: ['Code', 'Code'],
  hoStepConfirm: ['Bestätigen', 'Confirm'],
  hoStepWait: ['Warten', 'Wait'],
  hoTile: ['Übergeben', 'Hand over'],
  hoTileText: [
    'An eine andere Organisation, mit Keywords, Rankings und Audits.',
    'To another organization, with keywords, rankings and audits.',
  ],
  hoTileOwner: [
    'Das können nur Inhaber der Organisation.',
    'Only owners of the organization can do this.',
  ],
  hoTileArchived: [
    'Hole die Website zuerst aus dem Archiv zurück.',
    'Restore the website from the archive first.',
  ],
  hoTileWait: [
    'Wartet auf den Empfänger. Der Code gilt bis {date}.',
    'Waiting for the recipient. The code is valid until {date}.',
  ],
  hoTileClaimed: [
    '{name} von {organization} möchte sie übernehmen.',
    '{name} from {organization} would like to take it over.',
  ],
  hoLook: ['Ansehen', 'View'],
  hoMoves: ['Geht mit', 'Moves along'],
  hoEnds: ['Endet dabei', 'Ends here'],
  hoEndsText: [
    'Verbindungen, Programmzugänge, Budgets und Zeitpläne',
    'Connections, program access, budgets and schedules',
  ],
  hoStays: ['Bleibt bei dir im Archiv', 'Stays in your archive'],
  hoNotYet: ['Noch nicht möglich', 'Not possible yet'],
  hoNotYetText: [
    'Ein Auftrag läuft noch. Sobald er fertig ist, geht es hier weiter.',
    'A job is still running. You can continue here once it is done.',
  ],
  hoBasics: ['Name, Markt und Sprache', 'Name, market and language'],
  hoKeywords: [
    '{count, plural, one {# Keyword} other {# Keywords}}',
    '{count, plural, one {# keyword} other {# keywords}}',
  ],
  hoMetrics: [
    '{count, plural, one {# eigener Suchwert} other {# eigene Suchwerte}}',
    '{count, plural, one {# own search figure} other {# own search figures}}',
  ],
  hoRankings: [
    '{count, plural, one {# eigene Ranking-Messung} other {# eigene Ranking-Messungen}}',
    '{count, plural, one {# own rank measurement} other {# own rank measurements}}',
  ],
  hoAudits: [
    '{count, plural, one {# Audit} other {# Audits}}',
    '{count, plural, one {# audit} other {# audits}}',
  ],
  hoDocuments: ['Dokumente', 'documents'],
  hoTasks: ['Aufgaben', 'tasks'],
  hoPurchased: ['gekaufte Suchwerte', 'purchased search data'],
  hoOwnAudits: ['Audits', 'audits'],
  hoEmail: ['E-Mail des Empfängers (optional)', 'Recipient’s email (optional)'],
  hoEmailHint: [
    'Der Link geht dann direkt dorthin. Den Code siehst du trotzdem.',
    'The link goes straight there. You still see the code.',
  ],
  hoCreate: ['Code erstellen', 'Create code'],
  hoRenew: ['Neuen Code erstellen', 'Create new code'],
  hoRenewHint: ['Der bisherige Code gilt dann nicht mehr.', 'The previous code then stops working.'],
  hoReceiver: ['Empfänger', 'Recipient'],
  hoSend: [
    'Schick den Code der Person, die die Website bekommt.',
    'Send the code to the person who will get the website.',
  ],
  hoMailPending: ['Einladung zur Übergabe wird verschickt.', 'Sending the handover invitation.'],
  hoSent: ['Einladung zur Übergabe verschickt.', 'Handover invitation sent.'],
  hoFailed: [
    'Versand fehlgeschlagen. Erstelle einen neuen Link und kopiere ihn.',
    'Delivery failed. Create a new link and copy it.',
  ],
  hoMailed: [
    'Der Link geht an {email}. Du kannst ihn auch selbst weitergeben.',
    'The link goes to {email}. You can also pass it on yourself.',
  ],
  hoCopyCode: ['Code kopieren', 'Copy code'],
  hoOnce: [
    'Gilt bis {date} und nur einmal. Am Ende bestätigst du noch, an wen sie geht.',
    'Valid until {date}, for one use. You confirm the recipient at the end.',
  ],
  hoHidden: [
    'Der Code war nur einmal sichtbar und gilt bis {date}. Ist er weg, erstelle einen neuen.',
    'The code was shown once and is valid until {date}. If it is lost, create a new one.',
  ],
  hoWithdraw: ['Zurückziehen', 'Withdraw'],
  hoDecline: ['Ablehnen', 'Decline'],
  hoFinish: ['Endgültig übergeben', 'Hand over for good'],
  hoFinished: ['Fertig', 'Done'],
  hoAsk: [
    '{name} von {organization} möchte die Website übernehmen. Stimmt das?',
    '{name} from {organization} would like to take over the website. Is that right?',
  ],
  hoAfter: [
    'Danach liegt {domain} bei dir im Archiv. Alle Zugänge und Abrufe enden.',
    'After that, {domain} stays in your archive. All access and requests end.',
  ],
  hoOther: [
    'Bestätigen kann nur die Person, die den Code erstellt hat.',
    'Only the person who created the code can confirm.',
  ],
  hoChanged: [
    'Die Angaben haben sich inzwischen geändert. Lehne ab und erstelle einen neuen Code.',
    'The details have changed since then. Decline and create a new code.',
  ],
  hoChangedCode: [
    'Die Angaben haben sich inzwischen geändert. Der Code gilt nicht mehr.',
    'The details have changed since then. The code no longer works.',
  ],
  hoRetry: [
    'Gerade hat sich etwas geändert. Prüfe die Angaben noch einmal.',
    'Something has just changed. Please check the details again.',
  ],
  hoTheirDomain: ['{organization} hat {domain} schon.', '{organization} already has {domain}.'],
  hoTheirRoom: [
    '{organization} hat keinen Platz für eine weitere Website.',
    '{organization} has no room for another website.',
  ],
  hoDone: ['{domain} gehört jetzt zu {organization}.', '{domain} now belongs to {organization}.'],
  hoWithdrawn: ['Zurückgezogen. Der Code gilt nicht mehr.', 'Withdrawn. The code no longer works.'],
  hoDeclined: ['Abgelehnt. {domain} bleibt bei dir.', 'Declined. {domain} stays with you.'],
  hoNew: ['Neu anlegen', 'Add new'],
  hoTake: ['Mit Code übernehmen', 'Take over with code'],
  hoCode: ['Übergabecode', 'Handover code'],
  hoCodeHelp: [
    'Du bekommst ihn von der Person, die die Website abgibt.',
    'You get it from the person who hands over the website.',
  ],
  hoCodeWrong: [
    'Dieser Code gilt nicht. Er ist abgelaufen, schon benutzt oder vertippt. Bitte um einen neuen.',
    'This code does not work. It has expired, was already used or has a typo. Ask for a new one.',
  ],
  hoFrom: ['Von {organization}, der Code gilt bis {date}.', 'From {organization}, valid until {date}.'],
  hoGet: ['Du bekommst', 'You get'],
  hoConnect: ['Du verbindest neu', 'You connect again'],
  hoConnectText: [
    'Google, Besucher und GitHub mit deinen Konten',
    'Google, visitors and GitHub with your accounts',
  ],
  hoFree: ['Kostet nichts', 'Costs nothing'],
  hoFreeText: [
    'Messungen starten erst, wenn du sie einschaltest.',
    'Measurements start only once you turn them on.',
  ],
  hoAccept: ['Übernehmen', 'Take over'],
  hoHave: ['{domain} gibt es bei dir schon', 'You already have {domain}'],
  hoHaveText: [
    'Eine Domain kann nur einmal da sein. Lösche zuerst deine Website endgültig.',
    'A domain can exist only once. Delete your own website for good first.',
  ],
  hoHaveAway: [
    '{domain} liegt bei dir im Archiv oder Papierkorb',
    '{domain} is in your archive or trash',
  ],
  hoHaveAwayText: [
    'Du kannst sie von dort zurückholen. Übernehmen geht erst, wenn sie endgültig gelöscht ist.',
    'You can restore it from there. Taking it over works once it is deleted for good.',
  ],
  hoFull: ['Kein Platz für eine weitere Website', 'No room for another website'],
  hoFullText: [
    'Diese Organisation hat schon 100 Websites. Archiviere zuerst eine.',
    'This organization already has 100 websites. Archive one first.',
  ],
  hoBusy: ['Bei {organization} läuft noch ein Auftrag', '{organization} still has a job running'],
  hoBusyText: [
    'Versuche es später noch einmal. Der Code bleibt gültig.',
    'Try again later. The code stays valid.',
  ],
  hoWaitMail: [
    '{organization} bestätigt jetzt noch einmal. Du bekommst eine E-Mail, sobald die Website da ist.',
    '{organization} now confirms once more. You get an email as soon as the website is here.',
  ],
  hoWait: [
    '{organization} bestätigt jetzt noch einmal. Danach erscheint die Website hier von allein.',
    '{organization} now confirms once more. After that, the website appears here by itself.',
  ],
  hoPending: [
    'Wartet auf die Bestätigung von {organization}, bis {date}',
    'Waiting for {organization} to confirm, until {date}',
  ],
  hoNobody: [
    'Übernehmen können nur Inhaber einer Organisation',
    'Only owners of an organization can take over a website',
  ],
  hoNobodyText: [
    'Gib den Link an den Inhaber deiner Organisation weiter.',
    'Pass the link on to the owner of your organization.',
  ],
  hoArrived: [
    '{domain} ist da und gehört jetzt zu {organization}.',
    '{domain} is here and now belongs to {organization}.',
  ],
  hoOpenSite: ['Website öffnen', 'Open website'],
} as const
