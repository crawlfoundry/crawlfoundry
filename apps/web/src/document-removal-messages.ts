export const documentRemovalMessages = {
  drmKept: [
    '„{name}“ aus {domain} löschen? Du kannst den Eintrag 30 Tage lang aus dem Papierkorb zurückholen.',
    'Delete “{name}” from {domain}? You can restore the entry from the trash for 30 days.',
  ],
  drmTrash: [
    '„{name}“ in den Papierkorb legen? Agenten, Suche und Berichte nutzen den Eintrag dann nicht mehr. Du kannst ihn 30 Tage lang aus dem Papierkorb zurückholen.',
    'Move “{name}” to the trash? Agents, search and reports no longer use the entry. You can restore it from the trash for 30 days.',
  ],
  drmPaid: ['Gekaufter Stand: Folgen des Löschens', 'Purchased snapshot: what deleting changes'],
  drmImported: ['Importierter Stand: Folgen des Löschens', 'Imported snapshot: what deleting changes'],
  drmDeleteLabel: ['Gespeicherten Stand löschen: {name}', 'Delete saved snapshot: {name}'],
  drmTarget: ['Ziel: {name} · Version {version}', 'Target: {name} · version {version}'],
  drmReceipt: [
    'Der Auftragsbeleg bleibt erhalten. Gelöscht wird nur das gespeicherte Ergebnis. Das Löschen kostet nichts und erstattet nichts, auch keine direkt beim Datenlieferanten abgerechneten Kosten.',
    'The job receipt is kept. Only the saved result is deleted. Deleting costs nothing and refunds nothing, including costs billed directly by the data supplier.',
  ],
  drmReuse: [
    'Du kannst das Ergebnis danach nicht mehr öffnen, auch nicht über Links aus Belegen. Es wird nicht mehr kostenlos wiederverwendet, außer ein anderer gespeicherter Stand passt zum Zeitraum.',
    'You can no longer open the result, including from receipt links. It is no longer reused for free unless another saved snapshot matches the period.',
  ],
  drmQuote: [
    'Das Löschen startet keinen neuen Abruf. Ein neuer Abruf braucht ein eigenes Preisangebot und deine Zustimmung und ist nicht in jedem Fall möglich. Ein bestätigter Abruf wird als neuer Stand gespeichert, auch bei gleichen Daten. Der gelöschte Stand kommt nicht zurück.',
    'Deleting starts no new request. A new request needs its own price quote and your consent and may not always be possible. A confirmed request is saved as a new snapshot, even with the same data. The deleted snapshot does not come back.',
  ],
  drmSchedule: [
    'Domain-Zeitpläne laufen unabhängig davon weiter. Pausiere sie bei Bedarf separat.',
    'Domain schedules keep running regardless. Pause them separately if needed.',
  ],
  drmLibrary: [
    'Dieser übernommene Stand wird danach nicht mehr zur Übernahme angeboten.',
    'This snapshot will no longer be offered for import.',
  ],
  drmFile: [
    'Eine eigene Datei kannst du jederzeit erneut importieren.',
    'You can import your own file again at any time.',
  ],
  drmGone: [
    'Dieser gespeicherte Stand ist nicht mehr vorhanden. Der Auftragsbeleg bleibt davon unberührt.',
    'This saved snapshot is no longer available. The job receipt is not affected.',
  ],
  drmCurrent: ['Aktuellen Stand anzeigen', 'Show current data'],
  drmRemoved: ['Gespeicherter Stand gelöscht', 'Saved snapshot deleted'],
} as const
